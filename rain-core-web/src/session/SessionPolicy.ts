import { RainError } from "../core/RainError";

export interface SessionPolicyOptions {
  /** Refresh proactively once fewer than this many seconds remain. Default 60. */
  refreshBufferSeconds?: number;
  /** Refresh inside the buffer and retry once after a rejected session. Default true. */
  autoRefresh?: boolean;
  /** Lifetime requested on refresh; `null` takes the backend default (900 s on Turnkey). */
  refreshExpirationSeconds?: number | null;
  /** Retries of an idempotent call after a transient failure (408, 429, 5xx, network). Default 2. */
  maxTransientRetries?: number;
  /** First backoff delay. Default 500. */
  initialRetryDelayMs?: number;
  /** Backoff ceiling; doubles from `initialRetryDelayMs` up to this. Default 4000. */
  maxRetryDelayMs?: number;
}

/** Expiry, refresh and retry behavior for the session that guards every wallet call. */
export interface SessionPolicy {
  readonly refreshBufferSeconds: number;
  readonly autoRefresh: boolean;
  readonly refreshExpirationSeconds: number | null;
  readonly maxTransientRetries: number;
  readonly initialRetryDelayMs: number;
  readonly maxRetryDelayMs: number;
}

export const SessionPolicy = {
  defaults: Object.freeze<SessionPolicy>({
    refreshBufferSeconds: 60,
    autoRefresh: true,
    refreshExpirationSeconds: null,
    maxTransientRetries: 2,
    initialRetryDelayMs: 500,
    maxRetryDelayMs: 4000,
  }),

  /**
   * Fills defaults and validates. Throws `InvalidConfig` (RAIN_102) for a negative or non-finite
   * value, a non-positive or fractional `refreshExpirationSeconds`, or `maxRetryDelayMs` below
   * `initialRetryDelayMs`.
   */
  create(options: SessionPolicyOptions = {}): SessionPolicy {
    const policy: SessionPolicy = { ...SessionPolicy.defaults, ...stripUndefined(options) };
    requireNonNegative("refreshBufferSeconds", policy.refreshBufferSeconds);
    requireNonNegative("initialRetryDelayMs", policy.initialRetryDelayMs);
    requireNonNegative("maxRetryDelayMs", policy.maxRetryDelayMs);
    if (!Number.isInteger(policy.maxTransientRetries) || policy.maxTransientRetries < 0) {
      throw invalid("maxTransientRetries must be a non-negative integer");
    }
    const ttl = policy.refreshExpirationSeconds;
    if (ttl !== null && (!Number.isInteger(ttl) || ttl <= 0)) {
      throw invalid("refreshExpirationSeconds must be a positive integer or null");
    }
    if (policy.maxRetryDelayMs < policy.initialRetryDelayMs) {
      throw invalid("maxRetryDelayMs must be at least initialRetryDelayMs");
    }
    return Object.freeze(policy);
  },
} as const;

function stripUndefined(options: SessionPolicyOptions): Partial<SessionPolicy> {
  return Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));
}

function requireNonNegative(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) throw invalid(`${name} must be a non-negative number`);
}

function invalid(details: string): RainError.InvalidConfig {
  return new RainError.InvalidConfig(`Session policy: ${details}`);
}
