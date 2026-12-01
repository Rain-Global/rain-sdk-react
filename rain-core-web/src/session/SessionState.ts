/**
 * A wallet provider's session as seen at the Rain boundary. `loading` while a persisted session is
 * still being read, `active` with its expiry, `expired` once that passes, `unauthenticated` when
 * there is no session at all.
 */
export type ProviderSessionState =
  | { readonly status: "loading" }
  | { readonly status: "active"; readonly expiresAtEpochSeconds: number }
  | { readonly status: "expired" }
  | { readonly status: "unauthenticated" };

export const ProviderSessionState = {
  loading: { status: "loading" } as ProviderSessionState,
  expired: { status: "expired" } as ProviderSessionState,
  unauthenticated: { status: "unauthenticated" } as ProviderSessionState,

  active(expiresAtEpochSeconds: number): ProviderSessionState {
    return { status: "active", expiresAtEpochSeconds };
  },

  equals(a: ProviderSessionState, b: ProviderSessionState): boolean {
    if (a.status !== b.status) return false;
    return a.status !== "active" || a.expiresAtEpochSeconds === (b as typeof a).expiresAtEpochSeconds;
  },
} as const;

/**
 * A value over time. `subscribe` delivers the current value immediately, then every change, and
 * returns the unsubscribe function.
 */
export interface Subscribable<T> {
  subscribe(listener: (value: T) => void): () => void;
}
