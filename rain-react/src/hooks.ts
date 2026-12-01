import { type ProviderId, type RainClient, RainError, type Subscribable } from "@rainxyz/core";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useRainSdk } from "./RainSdkProvider";

export type RainClientState =
  | { readonly status: "loading"; readonly client?: undefined; readonly error?: undefined }
  | { readonly status: "ready"; readonly client: RainClient; readonly error?: undefined }
  | { readonly status: "error"; readonly client?: undefined; readonly error: RainError };

const LOADING: RainClientState = { status: "loading" };

/** Resolves the registered provider's `RainClient`; `loading` until it is ready, and during SSR. */
export function useRainClient(providerId: ProviderId): RainClientState {
  const sdk = useRainSdk();
  const [resolved, setResolved] = useState<{
    sdk: unknown;
    providerId: ProviderId;
    state: RainClientState;
  }>();

  useEffect(() => {
    let live = true;
    sdk.provider(providerId).then(
      (client) => {
        if (live) setResolved({ sdk, providerId, state: { status: "ready", client } });
      },
      (error: unknown) => {
        if (live) setResolved({ sdk, providerId, state: { status: "error", error: RainError.from(error) } });
      },
    );
    return () => {
      live = false;
    };
  }, [sdk, providerId]);

  return resolved?.sdk === sdk && resolved.providerId === providerId ? resolved.state : LOADING;
}

/** Anything exposing a session the way Rain's provider descriptors do. */
export interface SessionStateSource<S> {
  readonly sessionState: Subscribable<S>;
  currentSessionState(): S;
}

/** The provider's session state, re-rendering on every change. */
export function useSessionState<S>(provider: SessionStateSource<S>): S {
  const subscribe = useCallback(
    (onChange: () => void) => provider.sessionState.subscribe(() => onChange()),
    [provider],
  );
  const snapshot = useCallback(() => provider.currentSessionState(), [provider]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

const AUTH_ACTIONS = [
  "sendLoginCode",
  "confirmLoginCode",
  "sendSecondLoginCode",
  "confirmSecondLoginCode",
  "loginWithPasskey",
  "signUpWithPasskey",
  "addPasskey",
  "sendContactVerificationCode",
  "confirmContactVerification",
  "logout",
] as const;

type AuthAction = (typeof AUTH_ACTIONS)[number];

/** Anything exposing auth state the way `RainProvider` does. */
export interface WalletAuthSource<S> {
  readonly authState: Subscribable<S>;
  currentAuthState(): S;
}

export type RainWalletAuth<P extends WalletAuthSource<unknown>> = {
  readonly state: ReturnType<P["currentAuthState"]>;
} & { readonly [K in Extract<AuthAction, keyof P>]: P[K] };

/**
 * The Rain wallet's auth state plus its login actions, bound to `provider`. Call the passkey actions
 * directly from a click handler: Safari only allows WebAuthn inside a user gesture.
 */
export function useRainWalletAuth<P extends WalletAuthSource<unknown>>(provider: P): RainWalletAuth<P> {
  const subscribe = useCallback(
    (onChange: () => void) => provider.authState.subscribe(() => onChange()),
    [provider],
  );
  const snapshot = useCallback(() => provider.currentAuthState(), [provider]);
  const state = useSyncExternalStore(subscribe, snapshot, snapshot);
  const actions = useMemo(() => {
    const bound: Record<string, unknown> = {};
    for (const name of AUTH_ACTIONS) {
      const action = (provider as unknown as Record<string, unknown>)[name];
      if (typeof action === "function") bound[name] = action.bind(provider);
    }
    return bound;
  }, [provider]);
  return useMemo(() => ({ ...actions, state }) as RainWalletAuth<P>, [actions, state]);
}

/** The chain ids Auth Pull is enabled on for the SDK in context. */
export function useAuthPullChains(): ReadonlySet<number> {
  return useRainSdk().authPullChainIds;
}
