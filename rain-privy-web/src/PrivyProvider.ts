import {
  type Capability,
  type ProviderContext,
  type ProviderDescriptor,
  ProviderId,
  RainError,
  SessionPolicy,
  type SessionPolicyOptions,
  type Subscribable,
  type WalletProvider,
} from "@rainxyz/core";
import { registerPrivyErrorMapping } from "./PrivyErrorMapping";
import { PrivySessionCoordinator, type PrivySessionState } from "./PrivySessionCoordinator";
import { PrivyWalletProviderAdapter, privyCapabilities } from "./PrivyWalletProviderAdapter";
import type { PrivyEthereumWallet, PrivySolanaWallet } from "./PrivyWallets";

/** Retry behavior for Privy calls. Out-of-range values throw `InvalidConfig`. */
export type PrivySessionPolicy = Pick<
  SessionPolicyOptions,
  "maxTransientRetries" | "initialRetryDelayMs" | "maxRetryDelayMs"
>;

export interface PrivyConfig {
  /** The user's embedded Ethereum wallet from `useWallets()` (`walletClientType === "privy"`). */
  ethereumWallet: PrivyEthereumWallet;
  /** The embedded Solana wallet from `@privy-io/react-auth/solana`'s `useWallets()`; required on Solana. */
  solanaWallet?: PrivySolanaWallet | undefined;
  /** Overrides the EVM address; defaults to `ethereumWallet.address`. */
  walletAddress?: string | undefined;
  sessionPolicy?: PrivySessionPolicy | undefined;
  /** Fires once per session death discovered by a wallet call. Log the user in again here. */
  onSessionExpired?: (() => void) | undefined;
}

export interface PrivyProviderOptions {
  /** @internal Test seam. */
  sleep?: ((ms: number) => Promise<void>) | undefined;
}

/**
 * The Privy embedded-wallet provider, EVM and Solana. Bring-your-own: your app logs the user in with
 * `@privy-io/react-auth` and hands Rain the connected wallets. Build a new provider after a re-login.
 *
 * ```tsx
 * import { PrivyProvider as RainPrivy } from "@rainxyz/privy";
 * const { wallets } = useWallets();
 * const ethereumWallet = wallets.find((w) => w.walletClientType === "privy");
 * const rain = await RainSdk.builder().rpcEndpoints({ 8453: url }).register(new RainPrivy({ ethereumWallet })).build();
 * ```
 */
export class PrivyProvider implements ProviderDescriptor {
  readonly id = ProviderId.privy;
  readonly capabilities: ReadonlySet<Capability> = privyCapabilities;

  readonly #config: PrivyConfig;
  readonly #sessions: PrivySessionCoordinator;

  constructor(config: PrivyConfig, options: PrivyProviderOptions = {}) {
    registerPrivyErrorMapping();
    if (!config?.ethereumWallet) throw new RainError.InvalidConfig("PrivyConfig.ethereumWallet is required");
    this.#config = config;
    this.#sessions = new PrivySessionCoordinator(SessionPolicy.create(config.sessionPolicy), {
      onSessionExpired: config.onSessionExpired,
      sleep: options.sleep,
    });
  }

  /** The session over time, driven by wallet-call outcomes. */
  get sessionState(): Subscribable<PrivySessionState> {
    return this.#sessions.sessionState;
  }

  currentSessionState(): PrivySessionState {
    return this.#sessions.currentState();
  }

  /**
   * Checks the session with a round trip to the embedded wallet; `TokenExpired` (after the hook)
   * when Privy no longer has one. Privy refreshes its own session before each call.
   */
  async refreshSession(): Promise<void> {
    try {
      await this.#sessions.executeRead(async () => {
        const provider = await this.#config.ethereumWallet.getEthereumProvider();
        return provider.request({ method: "eth_accounts" });
      });
    } catch (error) {
      throw RainError.from(error);
    }
  }

  /** Silences the expiry hook; call when discarding this provider. */
  close(): void {
    this.#sessions.stop();
  }

  async create(context: ProviderContext): Promise<WalletProvider> {
    const adapter = new PrivyWalletProviderAdapter({
      ethereumWallet: this.#config.ethereumWallet,
      solanaWallet: this.#config.solanaWallet,
      walletAddress: this.#config.walletAddress,
      sessions: this.#sessions,
      rpcEndpoints: context.rpcEndpoints,
      jsonRpc: context.jsonRpcClient,
      chainReader: context.evmChainReader,
      solana: context.solanaSupport,
      tokenStore: context.tokenStore,
    });
    await adapter.getWalletAddress();
    return adapter;
  }
}
