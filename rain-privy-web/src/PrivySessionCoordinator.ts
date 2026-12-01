import { isRainError, RainError, type SessionPolicy, type Subscribable } from "@rainxyz/core";
import { RainLogger, StateStream } from "@rainxyz/core/adapter";
import { isTransientPrivyError, mapPrivyError } from "./PrivyErrorMapping";

/**
 * The Privy session at the Rain boundary, following wallet-call outcomes.
 *
 * - `loading` — no Privy call has completed yet.
 * - `active` — the last Privy call succeeded.
 * - `unauthenticated` — Privy rejected a call for want of a session; log the user in again and
 *   build a new provider from the new wallets.
 */
export type PrivySessionState = "loading" | "active" | "unauthenticated";

/**
 * Guards every Privy call: terminal auth classification (Privy refreshes its own session before each
 * call, so an auth failure that reaches Rain is final), transient backoff on reads, and the expiry
 * hook once per session death.
 */
export class PrivySessionCoordinator {
  readonly #policy: SessionPolicy;
  readonly #onSessionExpired: (() => void) | undefined;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #state = new StateStream<PrivySessionState>("loading");
  #expiryNotified = false;
  #stopped = false;

  constructor(
    policy: SessionPolicy,
    options: {
      onSessionExpired?: (() => void) | undefined;
      sleep?: ((ms: number) => Promise<void>) | undefined;
    },
  ) {
    this.#policy = policy;
    this.#onSessionExpired = options.onSessionExpired;
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  get sessionState(): Subscribable<PrivySessionState> {
    return this.#state;
  }

  currentState(): PrivySessionState {
    return this.#state.value;
  }

  /** Permanently silences the hook. */
  stop(): void {
    this.#stopped = true;
  }

  /** Idempotent call: transient failures are retried. */
  executeRead<T>(block: () => Promise<T>): Promise<T> {
    return this.#execute(true, block);
  }

  /** Non-idempotent call: never retried. */
  executeWrite<T>(block: () => Promise<T>): Promise<T> {
    return this.#execute(false, block);
  }

  async #execute<T>(idempotent: boolean, block: () => Promise<T>): Promise<T> {
    if (this.#state.value === "unauthenticated") throw new RainError.TokenExpired();
    let transientRetries = 0;
    let backoff = this.#policy.initialRetryDelayMs;
    for (;;) {
      try {
        const result = await block();
        this.#expiryNotified = false;
        if (!this.#stopped) this.#state.set("active");
        return result;
      } catch (error) {
        if (isAuthFailure(error)) throw this.#expiredError(error);
        if (idempotent && transientRetries < this.#policy.maxTransientRetries && isTransient(error)) {
          transientRetries += 1;
          RainLogger.warn("Transient Privy failure, retrying", {
            attempt: transientRetries,
            of: this.#policy.maxTransientRetries,
          });
          await this.#sleep(backoff);
          backoff = Math.min(backoff * 2, this.#policy.maxRetryDelayMs);
          continue;
        }
        throw error;
      }
    }
  }

  #expiredError(cause: unknown): RainError {
    RainLogger.warn("Privy session is no longer usable", {
      error: cause instanceof Error ? cause.name : typeof cause,
    });
    this.#state.set("unauthenticated");
    if (!this.#stopped && !this.#expiryNotified) {
      this.#expiryNotified = true;
      try {
        this.#onSessionExpired?.();
      } catch (error) {
        RainLogger.warn("onSessionExpired threw", {
          error: error instanceof Error ? error.name : typeof error,
        });
      }
    }
    return new RainError.TokenExpired();
  }
}

function isAuthFailure(error: unknown): boolean {
  if (isRainError(error)) return error.kind === "tokenExpired";
  return mapPrivyError(error)?.kind === "tokenExpired";
}

function isTransient(error: unknown): boolean {
  if (isTransientPrivyError(error)) return true;
  if (isRainError(error)) return error.kind === "networkError";
  return error instanceof TypeError && /fetch|network|load failed/i.test(error.message);
}
