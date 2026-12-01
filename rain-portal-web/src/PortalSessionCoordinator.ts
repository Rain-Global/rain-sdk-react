import { isRainError, RainError, type SessionPolicy, type Subscribable } from "@rainxyz/core";
import { RainLogger, StateStream } from "@rainxyz/core/adapter";
import { isTransientPortalError, mapPortalAuth } from "./PortalErrorMapping";

/**
 * The Portal session at the Rain boundary. Portal exposes no auth state, so this follows call
 * outcomes and lags until a call runs.
 *
 * - `unknown` — no Portal call has completed for this token yet.
 * - `active` — the last call or token install succeeded.
 * - `refreshing` — a new token is being installed.
 * - `expired` — Portal rejected the token and no fresh one could be installed.
 */
export type PortalSessionState = "unknown" | "active" | "refreshing" | "expired";

type Outcome = { fresh: true } | { fresh: false; cause?: unknown };

export interface PortalSessionCoordinatorOptions {
  onSessionTokenNeeded?: (() => Promise<string | null | undefined>) | undefined;
  onSessionExpired?: (() => void) | undefined;
  /** Rebuilds the Portal client around `token`. */
  installToken: (token: string) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Guards every Portal call: auth classification, refresh on a rejected token (host re-mint plus
 * client rebuild, single-flighted), transient backoff on reads, and the expiry hook once per dead
 * token.
 */
export class PortalSessionCoordinator {
  readonly #policy: SessionPolicy;
  readonly #options: PortalSessionCoordinatorOptions;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #state = new StateStream<PortalSessionState>("unknown");
  #expiryNotified = false;
  #stopped = false;
  #tokenEpoch = 0;
  #failedRefreshes = 0;
  #inFlight: Promise<Outcome> | undefined;

  constructor(policy: SessionPolicy, options: PortalSessionCoordinatorOptions) {
    this.#policy = policy;
    this.#options = options;
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  get sessionState(): Subscribable<PortalSessionState> {
    return this.#state;
  }

  currentState(): PortalSessionState {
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

  /** Non-idempotent call: retried only once, after a token refresh. */
  executeWrite<T>(block: () => Promise<T>): Promise<T> {
    return this.#execute(false, block);
  }

  /** Re-mints and rebuilds now; throws `TokenExpired` (after the hook) on failure. */
  async refreshNow(): Promise<void> {
    const outcome = await this.#singleFlight(true, () => this.#refreshOutcome());
    if (!outcome.fresh) throw this.#expiredError(outcome.cause);
  }

  /**
   * Installs a host-minted token, waiting out an in-flight refresh rather than joining it. A token
   * that cannot be installed throws `InvalidConfig` and leaves the client, state and hook untouched.
   */
  async installNow(token: string): Promise<void> {
    if (!token.trim()) throw new RainError.InvalidConfig("Portal session token must not be empty");
    const outcome = await this.#singleFlight(false, async () => {
      const previous = this.#state.value;
      const result = await this.#installOutcome(token);
      if (!result.fresh) this.#state.set(previous);
      return result;
    });
    if (!outcome.fresh) {
      throw new RainError.InvalidConfig(
        `Portal session token could not be installed: ${messageOf(outcome.cause) ?? "unknown error"}`,
      );
    }
  }

  async #execute<T>(idempotent: boolean, block: () => Promise<T>): Promise<T> {
    let refreshedAfterAuthFailure = false;
    let transientRetries = 0;
    let backoff = this.#policy.initialRetryDelayMs;
    for (;;) {
      if (this.#state.value === "expired") {
        if (refreshedAfterAuthFailure || !this.#canRefresh) throw this.#expiredError();
        refreshedAfterAuthFailure = true;
        await this.#refreshOrExpire(this.#tokenEpoch, this.#failedRefreshes, undefined);
      }
      const epoch = this.#tokenEpoch;
      const failures = this.#failedRefreshes;
      try {
        const result = await block();
        this.#markActive();
        return result;
      } catch (error) {
        if (this.#isAuthFailure(error)) {
          if (refreshedAfterAuthFailure) throw this.#expiredError(error);
          refreshedAfterAuthFailure = true;
          if (this.#tokenEpoch !== epoch) continue;
          if (!this.#canRefresh) throw this.#expiredError(error);
          await this.#refreshOrExpire(epoch, failures, error);
          continue;
        }
        if (idempotent && transientRetries < this.#policy.maxTransientRetries && isTransient(error)) {
          transientRetries += 1;
          RainLogger.warn("Transient Portal failure, retrying", {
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

  get #canRefresh(): boolean {
    return this.#policy.autoRefresh && this.#options.onSessionTokenNeeded !== undefined;
  }

  async #refreshOrExpire(epochSeen: number, failuresSeen: number, cause: unknown): Promise<void> {
    const outcome = await this.#singleFlight(true, async () => {
      if (this.#tokenEpoch !== epochSeen) return { fresh: true };
      if (this.#failedRefreshes !== failuresSeen) return { fresh: false };
      return this.#refreshOutcome();
    });
    if (!outcome.fresh) throw this.#expiredError(outcome.cause ?? cause);
  }

  /** Joining callers adopt an in-flight outcome; others wait for it, then run their own. */
  async #singleFlight(joinExisting: boolean, work: () => Promise<Outcome>): Promise<Outcome> {
    for (;;) {
      const existing = this.#inFlight;
      const slot = existing ?? work();
      if (!existing) this.#inFlight = slot;
      const outcome = await slot;
      if (this.#inFlight === slot) this.#inFlight = undefined;
      if (!existing || joinExisting) return outcome;
    }
  }

  async #refreshOutcome(): Promise<Outcome> {
    const outcome = await this.#attemptRefresh();
    if (!outcome.fresh) this.#failedRefreshes += 1;
    return outcome;
  }

  async #attemptRefresh(): Promise<Outcome> {
    const mint = this.#options.onSessionTokenNeeded;
    if (!mint) return { fresh: false };
    this.#state.set("refreshing");
    let token: string | null | undefined;
    try {
      token = await mint();
    } catch (error) {
      RainLogger.warn("Portal session token re-mint failed", { error: nameOf(error) });
      return { fresh: false, cause: error };
    }
    if (!token?.trim()) {
      RainLogger.warn("Host declined to re-mint the Portal session token");
      return { fresh: false };
    }
    return this.#installOutcome(token);
  }

  async #installOutcome(token: string): Promise<Outcome> {
    this.#state.set("refreshing");
    try {
      await this.#options.installToken(token);
    } catch (error) {
      RainLogger.warn("Portal client rebuild with the new session token failed", { error: nameOf(error) });
      return { fresh: false, cause: error };
    }
    this.#tokenEpoch += 1;
    this.#expiryNotified = false;
    this.#markActive();
    return { fresh: true };
  }

  #markActive(): void {
    if (!this.#stopped) this.#state.set("active");
  }

  #expiredError(cause?: unknown): RainError {
    if (cause !== undefined) {
      RainLogger.warn("Portal session token is no longer usable", { error: nameOf(cause) });
    }
    this.#state.set("expired");
    if (!this.#stopped && !this.#expiryNotified) {
      this.#expiryNotified = true;
      try {
        this.#options.onSessionExpired?.();
      } catch (error) {
        RainLogger.warn("onSessionExpired threw", { error: nameOf(error) });
      }
    }
    return new RainError.TokenExpired();
  }

  #isAuthFailure(error: unknown): boolean {
    if (isRainError(error)) return error.kind === "tokenExpired";
    return mapPortalAuth(error) !== undefined;
  }
}

function isTransient(error: unknown): boolean {
  if (isTransientPortalError(error)) return true;
  if (isRainError(error)) {
    if (error.kind === "networkError") return true;
    return error.kind === "providerError" && isTransient(error.cause);
  }
  return error instanceof TypeError && /fetch|network|load failed/i.test(error.message);
}

function nameOf(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

function messageOf(error: unknown): string | undefined {
  return error instanceof Error ? error.message : error === undefined ? undefined : String(error);
}
