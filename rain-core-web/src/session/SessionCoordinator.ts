import { isRainError, RainError } from "../core/RainError";
import { RainLogger } from "../core/RainLogger";
import { SessionPolicy } from "./SessionPolicy";
import { ProviderSessionState, type Subscribable } from "./SessionState";
import { StateStream } from "./StateStream";

/** @internal Adapter API. */
export interface SessionSnapshot {
  readonly expiresAtEpochSeconds: number;
}

/**
 * The vendor side of a {@link SessionCoordinator}: reading and refreshing the session, and telling
 * session rejections and transient failures apart from everything else.
 *
 * @internal Adapter API.
 */
export interface SessionBackend<S extends SessionSnapshot> {
  /** The stored session, expired or not; `undefined` when there is none. */
  readSession(): Promise<S | undefined>;
  /** True while the vendor is still restoring a persisted session. Default false. */
  isRestoring?(): boolean;
  refresh(expirationSeconds: number | null): Promise<void>;
  /** The vendor rejected the session (HTTP 401 or its equivalent). */
  isAuthFailure(error: unknown): boolean;
  /** Worth retrying an idempotent call: 408, 429, 5xx, network. */
  isTransient(error: unknown): boolean;
  /** Runs `task` exclusively, e.g. under a Web Lock every tab shares. Default: runs it directly. */
  exclusive?<T>(task: () => Promise<T>): Promise<T>;
}

/** @internal Adapter API. */
export interface SessionCoordinatorOptions {
  onSessionExpired?: (() => void) | undefined;
  nowSeconds?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** How often a monitored session is re-read. Default 15 000. */
  pollIntervalMs?: number;
}

const DEFAULT_POLL_INTERVAL_MS = 15_000;
// Timers run on a monotonic clock while expiry is wall time; the pad keeps a check that fires a
// hair early from re-deriving `active` forever.
const EXPIRY_CHECK_PADDING_MS = 50;
const MAX_TIMER_MS = 2 ** 31 - 1;
const RESTORE_CHECK_INTERVAL_MS = 50;
const RESTORE_MAX_CHECKS = 200;

/**
 * Guards every vendor call behind the session policy: an expiry check, a single-flight proactive
 * refresh inside the buffer, one refresh-and-retry after a rejected session, and transient backoff
 * for idempotent calls. A session that cannot be recovered surfaces as `TokenExpired` and fires
 * `onSessionExpired` once per session death; the hook re-arms when a live session is seen again.
 *
 * @internal Adapter API.
 */
export class SessionCoordinator<S extends SessionSnapshot> {
  readonly #backend: SessionBackend<S>;
  readonly #policy: SessionPolicy;
  readonly #onSessionExpired: (() => void) | undefined;
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #pollIntervalMs: number;
  readonly #state: StateStream<ProviderSessionState>;

  #refreshing: Promise<void> | undefined;
  #sawSession = false;
  #expiryNotified = false;
  #stopped = false;
  #monitoring = false;
  #lastSettled: ProviderSessionState | undefined;
  #expiryTimer: ReturnType<typeof setTimeout> | undefined;
  #pollTimer: ReturnType<typeof setInterval> | undefined;

  constructor(
    backend: SessionBackend<S>,
    policy: SessionPolicy = SessionPolicy.defaults,
    options: SessionCoordinatorOptions = {},
  ) {
    this.#backend = backend;
    this.#policy = policy;
    this.#onSessionExpired = options.onSessionExpired;
    this.#now = options.nowSeconds ?? (() => Date.now() / 1000);
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.#state = new StateStream(ProviderSessionState.loading, ProviderSessionState.equals, () =>
      this.startMonitoring(),
    );
  }

  /** The session over time. The first subscriber starts monitoring. */
  get sessionState(): Subscribable<ProviderSessionState> {
    return this.#state;
  }

  /** The last state seen; `loading` until the session has been read once. */
  currentState(): ProviderSessionState {
    return this.#state.value;
  }

  /** Re-reads the session and publishes the result. */
  async sync(): Promise<ProviderSessionState> {
    if (this.#backend.isRestoring?.()) {
      this.#publish(ProviderSessionState.loading);
      return ProviderSessionState.loading;
    }
    const state = this.#derive(await this.#readQuietly());
    this.#publish(state);
    return state;
  }

  /** An idempotent call (reads, status polls): transient failures are retried. */
  executeRead<T>(block: (session: S) => Promise<T>): Promise<T> {
    return this.#execute(true, block);
  }

  /** A non-idempotent call (sends, signing): retried only after a refresh on a rejected session. */
  executeWrite<T>(block: (session: S) => Promise<T>): Promise<T> {
    return this.#execute(false, block);
  }

  /** Refreshes regardless of remaining lifetime; `TokenExpired` (after the hook) when it fails. */
  async refreshNow(): Promise<void> {
    if (await this.#readQuietly()) this.#sawSession = true;
    await this.#refreshOrExpire(true);
    this.#expiryNotified = false;
    await this.sync();
  }

  async recoverRejectedSession(cause: unknown): Promise<void> {
    if (!this.#policy.autoRefresh) throw this.#expired(cause);
    await this.#refreshOrExpire(true);
    this.#expiryNotified = false;
    await this.sync();
  }

  /** Marks a deliberate sign-out: publishes `unauthenticated` without firing `onSessionExpired`. */
  noteSignedOut(): void {
    this.#sawSession = false;
    this.#lastSettled = ProviderSessionState.unauthenticated;
    this.#publish(ProviderSessionState.unauthenticated);
  }

  /** Re-reads on an interval and at expiry so a silent session death is reported. Idempotent. */
  startMonitoring(): void {
    if (this.#monitoring || this.#stopped) return;
    this.#monitoring = true;
    this.#pollTimer = setInterval(() => void this.sync(), this.#pollIntervalMs);
    void this.sync();
  }

  /** Terminal: stops monitoring and never fires `onSessionExpired` again. */
  stopMonitoring(): void {
    this.#stopped = true;
    this.#monitoring = false;
    clearInterval(this.#pollTimer);
    clearTimeout(this.#expiryTimer);
    this.#pollTimer = undefined;
    this.#expiryTimer = undefined;
  }

  async #execute<T>(idempotent: boolean, block: (session: S) => Promise<T>): Promise<T> {
    let refreshedAfterRejection = false;
    let transientRetries = 0;
    let backoffMs = this.#policy.initialRetryDelayMs;
    for (;;) {
      const session = await this.#ensureValidSession();
      try {
        return await block(session);
      } catch (error) {
        if (isRainError(error) && error.kind !== "tokenExpired") throw error;
        if (this.#backend.isAuthFailure(error)) {
          // A rejected session means the request never executed, so one retry is safe.
          if (refreshedAfterRejection) throw this.#expired(error);
          refreshedAfterRejection = true;
          await this.recoverRejectedSession(error);
          continue;
        }
        if (
          idempotent &&
          transientRetries < this.#policy.maxTransientRetries &&
          this.#backend.isTransient(error)
        ) {
          transientRetries += 1;
          RainLogger.warn("Transient wallet-provider failure; retrying", {
            attempt: transientRetries,
            maxRetries: this.#policy.maxTransientRetries,
            error: errorName(error),
          });
          await this.#sleep(backoffMs);
          backoffMs = Math.min(backoffMs * 2, this.#policy.maxRetryDelayMs);
          continue;
        }
        throw error;
      }
    }
  }

  async #ensureValidSession(): Promise<S> {
    for (let checks = 0; this.#backend.isRestoring?.() && checks < RESTORE_MAX_CHECKS; checks += 1) {
      await this.#sleep(RESTORE_CHECK_INTERVAL_MS);
    }
    const session = await this.#readOrExpire();
    this.#sawSession = true;
    const remaining = session.expiresAtEpochSeconds - this.#now();
    if (remaining > this.#policy.refreshBufferSeconds) {
      this.#expiryNotified = false;
      this.#publish(this.#derive(session));
      return session;
    }
    if (!this.#policy.autoRefresh) {
      if (remaining <= 0) throw this.#expired();
      return session;
    }
    try {
      await this.#refresh(false);
    } catch (error) {
      // Only a rejected refresh, or a session already past expiry, is a death; a transient failure
      // inside the buffer proceeds on the still-valid session.
      const current = await this.#readQuietly();
      if (this.#backend.isAuthFailure(error) || !current || current.expiresAtEpochSeconds <= this.#now()) {
        throw this.#expired(error);
      }
      RainLogger.warn("Proactive session refresh failed; proceeding on the current session", {
        secondsLeft: Math.floor(current.expiresAtEpochSeconds - this.#now()),
        error: errorName(error),
      });
      return current;
    }
    const refreshed = await this.#readOrExpire();
    this.#publish(this.#derive(refreshed));
    return refreshed;
  }

  #refresh(force: boolean): Promise<void> {
    this.#refreshing ??= (async () => {
      try {
        const run = async () => {
          if (!force) {
            const current = await this.#readQuietly();
            if (current && current.expiresAtEpochSeconds - this.#now() > this.#policy.refreshBufferSeconds)
              return;
          }
          await this.#backend.refresh(this.#policy.refreshExpirationSeconds);
        };
        await (this.#backend.exclusive ? this.#backend.exclusive(run) : run());
      } catch (error) {
        RainLogger.warn("Session refresh failed", { error: errorName(error) });
        throw error;
      } finally {
        this.#refreshing = undefined;
      }
    })();
    return this.#refreshing;
  }

  async #refreshOrExpire(force: boolean): Promise<void> {
    try {
      await this.#refresh(force);
    } catch (error) {
      throw this.#expired(error);
    }
  }

  async #readOrExpire(): Promise<S> {
    let session: S | undefined;
    try {
      session = await this.#backend.readSession();
    } catch (error) {
      throw this.#expired(error);
    }
    if (!session) throw this.#expired();
    return session;
  }

  async #readQuietly(): Promise<S | undefined> {
    try {
      return await this.#backend.readSession();
    } catch {
      return undefined;
    }
  }

  #derive(session: S | undefined): ProviderSessionState {
    if (!session) return ProviderSessionState.unauthenticated;
    return session.expiresAtEpochSeconds <= this.#now()
      ? ProviderSessionState.expired
      : ProviderSessionState.active(session.expiresAtEpochSeconds);
  }

  #publish(state: ProviderSessionState): void {
    const changed = !ProviderSessionState.equals(this.#state.value, state);
    this.#state.set(state);
    if (state.status === "active") {
      this.#sawSession = true;
      this.#expiryNotified = false;
      this.#lastSettled = state;
    } else if (state.status !== "loading") {
      if (this.#lastSettled?.status === "active") this.#notifyExpired();
      this.#lastSettled = state;
    }
    if (changed || this.#expiryTimer === undefined) this.#scheduleExpiryCheck(state);
  }

  #scheduleExpiryCheck(state: ProviderSessionState): void {
    clearTimeout(this.#expiryTimer);
    this.#expiryTimer = undefined;
    if (!this.#monitoring || state.status !== "active") return;
    const delayMs = Math.max(0, (state.expiresAtEpochSeconds - this.#now()) * 1000) + EXPIRY_CHECK_PADDING_MS;
    this.#expiryTimer = setTimeout(
      () => {
        this.#expiryTimer = undefined;
        void this.sync();
      },
      Math.min(delayMs, MAX_TIMER_MS),
    );
  }

  #expired(cause?: unknown): RainError {
    if (cause !== undefined) RainLogger.warn("Session is no longer usable", { error: errorName(cause) });
    this.#notifyExpired();
    void this.sync();
    return new RainError.TokenExpired();
  }

  #notifyExpired(): void {
    const hook = this.#onSessionExpired;
    if (!hook || this.#stopped || !this.#sawSession || this.#expiryNotified) return;
    this.#expiryNotified = true;
    queueMicrotask(() => {
      try {
        hook();
      } catch (error) {
        RainLogger.warn("onSessionExpired threw", { error: errorName(error) });
      }
    });
  }
}

function errorName(error: unknown): string {
  if (isRainError(error)) return `${error.name}:${error.kind}`;
  return error instanceof Error ? error.name : typeof error;
}
