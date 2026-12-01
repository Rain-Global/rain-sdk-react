import {
  consoleLogSink,
  type NetworkConfig,
  type ProviderDescriptor,
  ProviderId,
  RainChain,
  RainSdk,
  type RainSdkBuilder,
} from "@rainxyz/core";
import { type PortalClient, type PortalConfig, PortalProvider } from "@rainxyz/portal";
import { type PrivyConfig, PrivyProvider } from "@rainxyz/privy";
import { TurnkeyProvider } from "@rainxyz/turnkey";
import { RainProvider, type RainWalletContact } from "@rainxyz/wallet";
import type { TurnkeyClient } from "@turnkey/core";
import { useSyncExternalStore } from "react";
import { type CollateralContract, RainApiClient } from "./RainApiClient";
import { SampleEnvironment } from "./SampleEnvironment";
import { SampleLog } from "./SampleLog";
import { type WalletChain, WalletChains } from "./WalletChain";

export type ProviderMode = "rain" | "turnkey" | "portal" | "privy";

export type ProviderHandle =
  | { readonly mode: "rain"; readonly provider: RainProvider }
  | { readonly mode: "turnkey"; readonly provider: TurnkeyProvider }
  | { readonly mode: "portal"; readonly provider: PortalProvider }
  | { readonly mode: "privy"; readonly provider: PrivyProvider };

export interface SessionSnapshot {
  readonly mode: ProviderMode;
  readonly chain: WalletChain;
  readonly sdk: RainSdk | null;
  readonly handle: ProviderHandle | null;
  /** The Rain wallet provider the login flow runs on, before any SDK is built. */
  readonly rainWallet: RainProvider;
  readonly rainApi: RainApiClient | null;
  readonly portal: PortalClient | null;
  /** Mounts Privy's React provider at the app root, so its wallets outlive route changes. */
  readonly privyApp: { readonly appId: string; readonly clientId?: string | undefined } | null;
}

const PROVIDER_IDS: Record<ProviderMode, ProviderId> = {
  rain: ProviderId.rain,
  turnkey: ProviderId.turnkey,
  portal: ProviderId.portal,
  privy: ProviderId.privy,
};

/**
 * `localhost` on localhost (those passkeys never carry over to a real domain), the shared demo
 * domain when served under it, and passkeys off anywhere else.
 */
export function demoPasskeyDomain(hostname = globalThis.location?.hostname ?? ""): string | null {
  if (hostname === "localhost") return "localhost";
  if (hostname === "passkeys.uptop.xyz" || hostname.endsWith(".passkeys.uptop.xyz"))
    return "passkeys.uptop.xyz";
  return null;
}

/** Demo purposes only: a real app asks its own backend, which holds the Api-Key. */
function mintWalletAuthToken(contact: RainWalletContact | null): Promise<string> {
  const api = snapshot.rainApi;
  if (!api) {
    return Promise.reject(
      new Error("Enter a sandbox Api-Key in the Rain API card to mint wallet auth tokens"),
    );
  }
  return api.mintWalletAuthToken(contact);
}

function newRainWallet(): RainProvider {
  return new RainProvider({
    environment: SampleEnvironment.rainWalletEnvironment,
    authTokenProvider: mintWalletAuthToken,
    passkeyDomain: demoPasskeyDomain(),
    onSessionExpired: () => SampleLog.w("RainWallet.session", "session expired; log in again"),
  });
}

const initialChain = WalletChains.selectable.find((chain) => chain.chainId === RainChain.baseSepolia);
if (!initialChain) throw new Error("Base Sepolia is not selectable");

let snapshot: SessionSnapshot = {
  mode: "rain",
  chain: initialChain,
  sdk: null,
  handle: null,
  rainWallet: newRainWallet(),
  rainApi: null,
  portal: null,
  privyApp: null,
};
const listeners = new Set<() => void>();

function update(patch: Partial<SessionSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  for (const listener of listeners) listener();
}

function builder(networkConfigs: NetworkConfig[]): RainSdkBuilder {
  return RainSdk.builder()
    .rpcEndpoints(networkConfigs)
    .registerTokens(WalletChains.demoTokens())
    .authPullConfig(SampleEnvironment.authPullConfig())
    .logger(consoleLogSink);
}

function requireNoSdk(): void {
  if (snapshot.sdk) throw new Error("Clear the session before initializing another provider");
}

async function initialize(handle: ProviderHandle, networkConfigs: NetworkConfig[]): Promise<void> {
  const sdk = await builder(networkConfigs)
    .register(handle.provider as ProviderDescriptor)
    .build();
  try {
    await sdk.provider(PROVIDER_IDS[handle.mode]);
  } catch (error) {
    sdk.close();
    if (handle.mode === "rain") update({ rainWallet: newRainWallet() });
    throw error;
  }
  update({ sdk, handle, mode: handle.mode });
  SampleLog.i("Session", `initialized ${handle.mode}`);
}

/** A discarded provider must never fire its hooks: closing the SDK closes its descriptors. */
function closeActive(): void {
  const { sdk, handle } = snapshot;
  if (!sdk) return;
  sdk.close();
  update({
    sdk: null,
    handle: null,
    portal: null,
    ...(handle?.mode === "rain" ? { rainWallet: newRainWallet() } : {}),
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const RainSession = {
  get current(): SessionSnapshot {
    return snapshot;
  },

  providerId(mode: ProviderMode): ProviderId {
    return PROVIDER_IDS[mode];
  },

  setMode(mode: ProviderMode): void {
    if (snapshot.sdk) throw new Error("Clear the session before switching providers");
    update({ mode });
  },

  setChain(chain: WalletChain): void {
    update({ chain });
  },

  setPrivyApp(appId: string, clientId?: string): void {
    update({ privyApp: { appId, clientId } });
  },

  /** The Rain wallet must already be authenticated. */
  async initializeRainWallet(): Promise<void> {
    requireNoSdk();
    return initialize({ mode: "rain", provider: snapshot.rainWallet }, WalletChains.networkConfigs());
  },

  async initializeTurnkey(client: TurnkeyClient): Promise<void> {
    requireNoSdk();
    const provider = new TurnkeyProvider({
      client,
      onSessionExpired: () => SampleLog.w("Turnkey.session", "session expired; log in again"),
    });
    return initialize({ mode: "turnkey", provider }, WalletChains.networkConfigs());
  },

  /** EVM chains only: Portal holds no Solana account. */
  async initializePortal(config: PortalConfig): Promise<void> {
    requireNoSdk();
    const provider = new PortalProvider(
      {
        ...config,
        onSessionExpired: () => SampleLog.w("Portal.session", "session token expired; paste a new one"),
      },
      { onPortalCreated: (portal) => update({ portal }) },
    );
    return initialize({ mode: "portal", provider }, WalletChains.networkConfigs({ evmOnly: true }));
  },

  async initializePrivy(config: PrivyConfig): Promise<void> {
    requireNoSdk();
    const provider = new PrivyProvider({
      ...config,
      onSessionExpired: () => SampleLog.w("Privy.session", "session expired; log in again"),
    });
    return initialize({ mode: "privy", provider }, WalletChains.networkConfigs());
  },

  /** Drops the SDK and its provider. Vendor sessions are cleared separately by each mode's logout. */
  reset(): void {
    closeActive();
    SampleLog.i("Session", "reset");
  },

  /**
   * Builds or replaces the Rain API client. Held in memory only; an empty key clears it. The user id
   * is only needed for withdrawals.
   */
  configureRainApi(apiKey: string, userId: string): void {
    const key = apiKey.trim();
    update({
      rainApi: key
        ? new RainApiClient({ baseUrl: SampleEnvironment.rainApiBaseUrl, apiKey: key, userId: userId.trim() })
        : null,
    });
  },

  requireRainApi(): RainApiClient {
    if (!snapshot.rainApi?.userId) throw new Error("Rain Api-Key and User ID required (Home screen)");
    return snapshot.rainApi;
  },

  /**
   * The user's collateral contract for `chain`, each token named by the SDK from its address. A
   * token the SDK cannot establish decimals for stays unnamed and cannot be withdrawn.
   */
  async fetchCollateralContract(chain: WalletChain): Promise<CollateralContract | null> {
    const contracts = await RainSession.requireRainApi().fetchCollateralContracts();
    const contract =
      contracts.find((c) => c.chainId === chain.chainId) ??
      contracts.find((c) => WalletChains.ownsCollateralContract(chain, c.chainId));
    if (!contract) return null;
    const sdk = snapshot.sdk;
    if (!sdk) return contract;
    const tokens = await Promise.all(
      contract.tokens.map(async (token) => {
        try {
          const info = await sdk.tokenMetadata(contract.chainId, token.address);
          return info ? { ...token, name: info.name, symbol: info.symbol, decimals: info.decimals } : token;
        } catch (error) {
          SampleLog.w("RainApi", `token ${token.address} rejected: ${(error as Error).message}`);
          return token;
        }
      }),
    );
    return { ...contract, tokens };
  },
};

export function useSession(): SessionSnapshot {
  return useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => snapshot,
  );
}
