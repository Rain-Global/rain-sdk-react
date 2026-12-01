import { authPullKind, type RainAuthPullConfig, supportedAuthPullChains } from "../constants/RainAuthPull";
import type { NetworkConfig } from "../models/NetworkConfig";
import type { RainEIP712Message } from "../models/RainEIP712Message";
import type { RainTransactionParameters } from "../models/RainTransactionParameters";
import type { TokenInfo } from "../models/TokenInfo";
import type { ProviderContext } from "../provider/ProviderContext";
import type { ProviderDescriptor } from "../provider/ProviderDescriptor";
import { ProviderId } from "../provider/ProviderId";
import { EvmChainReader } from "../services/chain-reader/EvmChainReader";
import { JsonRpcClient } from "../services/chain-reader/JsonRpcClient";
import { RainSolanaSupport } from "../services/solana/RainSolanaSupport";
import { TokenInfoValidation } from "../services/token-store/TokenInfoValidation";
import { TokenMetadataStore } from "../services/token-store/TokenMetadataStore";
import {
  type BuildEip712Params,
  type BuildWithdrawDataParams,
  TransactionBuilder,
} from "../services/transaction-builder/TransactionBuilder";
import { validateAndChecksum } from "../utils/hex";
import { isSecureUrl } from "../utils/url";
import type { RainClient } from "./RainClient";
import { RainError } from "./RainError";
import { RainLogger, type RainLogSink } from "./RainLogger";
import { RainSdkManager } from "./RainSdkManager";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

interface RainSdkInit {
  rpcEndpoints: Record<number, string>;
  descriptors: Map<ProviderId, ProviderDescriptor>;
  registeredTokens: TokenInfo[];
  authPullConfig: RainAuthPullConfig | undefined;
  rpc: JsonRpcClient;
}

/**
 * The SDK entry point: a registry of wallet providers plus the wallet-agnostic building that needs
 * none. Build one with {@link RainSdk.builder}; resolve a wallet-bound {@link RainClient} with
 * {@link RainSdk.provider} or {@link RainSdk.first}.
 */
export class RainSdk {
  readonly #rpcEndpoints: Readonly<Record<number, string>>;
  readonly #descriptors: Map<ProviderId, ProviderDescriptor>;
  readonly #tokenStore: TokenMetadataStore;
  readonly #chainReader: EvmChainReader;
  readonly #transactionBuilder: TransactionBuilder;
  readonly #solana: RainSolanaSupport;
  readonly #context: ProviderContext;
  readonly #authPullTokens: Readonly<Record<number, string>>;
  readonly #resolutions = new Map<ProviderId, Promise<RainClient>>();
  #closed = false;

  /**
   * The chains Auth Pull is enabled on for this instance: the configured `RainAuthPullConfig`'s
   * chains that have an RPC endpoint. Empty without a config. Gate host UI on this.
   */
  readonly authPullChainIds: ReadonlySet<number>;

  private constructor(init: RainSdkInit) {
    this.#rpcEndpoints = Object.freeze({ ...init.rpcEndpoints });
    this.#descriptors = init.descriptors;
    this.#chainReader = new EvmChainReader(this.#rpcEndpoints, init.rpc);
    this.#tokenStore = new TokenMetadataStore(this.#chainReader, init.registeredTokens);
    this.#transactionBuilder = new TransactionBuilder(this.#chainReader);
    this.#solana = new RainSolanaSupport(this.#rpcEndpoints, init.rpc);
    this.#context = Object.freeze({
      rpcEndpoints: this.#rpcEndpoints,
      tokenStore: this.#tokenStore,
      evmChainReader: this.#chainReader,
      jsonRpcClient: init.rpc,
      solanaSupport: this.#solana,
    });
    const trusted = Object.fromEntries(
      Object.entries(init.authPullConfig?.tokenAddresses ?? {}).filter(
        ([chainId]) => this.#rpcEndpoints[Number(chainId)],
      ),
    );
    this.#authPullTokens = Object.freeze(trusted);
    this.authPullChainIds = new Set(Object.keys(trusted).map(Number));
  }

  static builder(): RainSdkBuilder {
    return new RainSdkBuilder((init) => new RainSdk(init));
  }

  /** Registered provider ids. */
  get providerIds(): ReadonlySet<ProviderId> {
    return new Set(this.#descriptors.keys());
  }

  /** Registered descriptors, in registration order. */
  get providers(): readonly ProviderDescriptor[] {
    return [...this.#descriptors.values()];
  }

  /**
   * Resolves (and caches) the client for `id`. Concurrent first calls share one resolution, so the
   * descriptor's `create` runs once; a failed resolution is not cached.
   */
  provider(id: ProviderId): Promise<RainClient> {
    try {
      this.#requireOpen();
    } catch (error) {
      return Promise.reject(error);
    }
    const descriptor = this.#descriptors.get(id);
    if (!descriptor) {
      return Promise.reject(new RainError.ProviderNotRegistered(`No provider registered for id '${id}'`));
    }
    const existing = this.#resolutions.get(id);
    if (existing) return existing;
    const resolution = (async (): Promise<RainClient> => {
      let wallet: Awaited<ReturnType<ProviderDescriptor["create"]>>;
      try {
        wallet = await descriptor.create(this.#context);
      } catch (error) {
        throw RainError.from(error);
      }
      return new RainSdkManager({
        walletProvider: wallet,
        providerId: descriptor.id,
        capabilities: descriptor.capabilities,
        rpcEndpoints: this.#rpcEndpoints,
        tokenStore: this.#tokenStore,
        chainReader: this.#chainReader,
        transactionBuilder: this.#transactionBuilder,
        solanaWithdrawComposer: this.#solana.withdrawComposer,
        authPullChainIds: this.authPullChainIds,
        authPullTokenAddresses: this.#authPullTokens,
      });
    })();
    this.#resolutions.set(id, resolution);
    resolution.catch(() => {
      if (this.#resolutions.get(id) === resolution) this.#resolutions.delete(id);
    });
    return resolution;
  }

  /** Resolves the first registered provider (in registration order) matching `predicate`. */
  async first(predicate: (descriptor: ProviderDescriptor) => boolean): Promise<RainClient> {
    this.#requireOpen();
    for (const descriptor of this.#descriptors.values()) {
      if (predicate(descriptor)) return this.provider(descriptor.id);
    }
    throw new RainError.ProviderNotRegistered("No registered provider matches the requested capability");
  }

  /** Evicts resolved clients; the next `provider` call re-runs `create`. Idempotent. */
  reset(): void {
    const resolutions = [...this.#resolutions.values()];
    this.#resolutions.clear();
    for (const resolution of resolutions) {
      resolution.then((client) => client.reset()).catch(() => {});
    }
    RainLogger.info("Rain SDK: Reset (resolved clients evicted)");
  }

  /**
   * Terminal teardown: `reset()`, then `close()` on every descriptor. Afterwards `provider`, `first`,
   * `tokenMetadata` and `registerTokens` throw `SdkNotInitialized` (RAIN_101). Idempotent.
   */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.reset();
    for (const descriptor of this.#descriptors.values()) descriptor.close?.();
    RainLogger.info("Rain SDK: Closed (providers torn down)");
  }

  /** The collateral's current admin nonce, the value `buildEIP712Message` binds when `nonce` is omitted. */
  getLatestNonce(chainId: number, proxyAddress: string): Promise<bigint> {
    return this.#transactionBuilder.getLatestNonce(chainId, proxyAddress);
  }

  /** The collateral's answer, or `null` when the check could not run. Treat `null` as unknown. */
  isCollateralAdmin(options: {
    chainId: number;
    proxyAddress: string;
    walletAddress: string;
  }): Promise<boolean | null> {
    return this.#transactionBuilder.isCollateralAdmin(
      options.chainId,
      options.proxyAddress,
      options.walletAddress,
    );
  }

  /** The EIP-712 message a wallet signs to authorize a withdrawal, with the salt bound into it. */
  buildEIP712Message(options: BuildEip712Params): Promise<RainEIP712Message> {
    return this.#transactionBuilder.buildEIP712Message(options);
  }

  /** ABI-encodes `withdrawAsset` for the collateral controller. Pure encoding, no RPC. */
  buildWithdrawTransactionData(options: BuildWithdrawDataParams): string {
    return this.#transactionBuilder.buildWithdrawTransactionData(options);
  }

  buildTransactionParameters(options: {
    walletAddress: string;
    contractAddress: string;
    transactionData: string;
  }): RainTransactionParameters {
    return {
      from: options.walletAddress,
      to: options.contractAddress,
      value: "0x0",
      data: options.transactionData,
    };
  }

  /**
   * Registers token metadata, stored before this resolves. The whole list is validated first; one
   * bad entry registers nothing. Registry tokens cannot be overridden.
   */
  async registerTokens(tokens: readonly TokenInfo[]): Promise<void> {
    this.#requireOpen();
    this.#tokenStore.register(tokens);
  }

  /**
   * Metadata for a token known only by address: registry, registered tokens, then on-chain reads.
   * `null` only when decimals could not be established, never a guessed 18. Solana resolves from the
   * registry and registered tokens only. Throws `InvalidConfig` for a chain with no RPC endpoint, a
   * malformed address, or chain decimals outside 0...77.
   */
  async tokenMetadata(chainId: number, address: string): Promise<TokenInfo | null> {
    this.#requireOpen();
    if (!this.#rpcEndpoints[chainId]) {
      throw new RainError.InvalidConfig(`No RPC endpoint configured for chainId=${chainId}`);
    }
    if (!TokenInfoValidation.isValidAddress(chainId, address)) {
      throw new RainError.InvalidConfig(`Malformed token address for chainId=${chainId}: ${address}`);
    }
    return this.#tokenStore.resolvedTokenInfo(chainId, address);
  }

  #requireOpen(): void {
    if (this.#closed) throw new RainError.SdkNotInitialized();
  }
}

/** Fluent builder for {@link RainSdk}. */
export class RainSdkBuilder {
  readonly #construct: (init: RainSdkInit) => RainSdk;
  #rpcEndpoints: Record<number, string> = {};
  readonly #descriptors = new Map<ProviderId, ProviderDescriptor>();
  #replaced: ProviderDescriptor[] = [];
  readonly #registeredTokens: TokenInfo[] = [];
  #authPullConfig: RainAuthPullConfig | undefined;
  #logger: RainLogSink | undefined;
  #rpc: JsonRpcClient | undefined;

  /** @internal */
  constructor(construct: (init: RainSdkInit) => RainSdk) {
    this.#construct = construct;
  }

  /** Chain id → RPC URL, or a `NetworkConfig` list. Required. */
  rpcEndpoints(endpoints: Readonly<Record<number, string>> | readonly NetworkConfig[]): this {
    this.#rpcEndpoints = Array.isArray(endpoints)
      ? Object.fromEntries((endpoints as readonly NetworkConfig[]).map((c) => [c.chainId, c.rpcUrl]))
      : { ...(endpoints as Record<number, string>) };
    return this;
  }

  /**
   * Registers a descriptor under its `id`. Re-registering an id replaces the prior descriptor, which
   * `build()` closes; registering the same instance again is a no-op.
   */
  register(descriptor: ProviderDescriptor): this {
    const previous = this.#descriptors.get(descriptor.id);
    if (previous && previous !== descriptor) this.#replaced.push(previous);
    this.#descriptors.set(descriptor.id, descriptor);
    return this;
  }

  /** Seeds the token store. Validated at `build()`. */
  registerTokens(tokens: readonly TokenInfo[]): this {
    this.#registeredTokens.push(...tokens);
    return this;
  }

  /** Enables Auth Pull for exactly these targets. Without it the approval methods fail closed. */
  authPullConfig(config: RainAuthPullConfig): this {
    this.#authPullConfig = config;
    return this;
  }

  /** Where SDK logs go. Default: silent. */
  logger(sink: RainLogSink): this {
    this.#logger = sink;
    return this;
  }

  /** @internal Overrides the JSON-RPC client (tests). */
  jsonRpcClient(client: JsonRpcClient): this {
    this.#rpc = client;
    return this;
  }

  /**
   * Validates the configuration and builds the SDK. Providers are optional: with none, the
   * wallet-agnostic building works and `provider` throws.
   */
  async build(): Promise<RainSdk> {
    const entries = Object.entries(this.#rpcEndpoints);
    if (entries.length === 0) throw new RainError.InvalidConfig("At least one RPC endpoint is required");
    for (const [chain, url] of entries) {
      const chainId = Number(chain);
      if (!Number.isInteger(chainId) || chainId <= 0 || !isSecureUrl(url)) {
        throw new RainError.InvalidConfig(`Invalid RPC endpoint for chainId ${chain}: ${url}`);
      }
    }
    TokenInfoValidation.requireValid(this.#registeredTokens);
    this.#validateAuthPullConfig();
    if (this.#descriptors.has(ProviderId.rain) && this.#descriptors.has(ProviderId.turnkey)) {
      throw new RainError.InvalidConfig(
        "The Rain wallet provider and the Turnkey provider cannot both be registered; they share one wallet backend and session storage",
      );
    }
    if (this.#logger) RainLogger.setSink(this.#logger);
    for (const descriptor of this.#replaced) descriptor.close?.();
    this.#replaced = [];
    return this.#construct({
      rpcEndpoints: this.#rpcEndpoints,
      descriptors: new Map(this.#descriptors),
      registeredTokens: [...this.#registeredTokens],
      authPullConfig: this.#authPullConfig,
      rpc: this.#rpc ?? new JsonRpcClient(),
    });
  }

  #validateAuthPullConfig(): void {
    const config = this.#authPullConfig;
    if (!config) return;
    const chains = Object.keys(config.tokenAddresses).map(Number);
    if (chains.length === 0)
      throw new RainError.InvalidConfig("Auth Pull must configure at least one token contract");
    const allowed = supportedAuthPullChains(authPullKind(config));
    const unexpected = chains.filter((c) => !allowed.has(c)).sort((a, b) => a - b);
    if (unexpected.length > 0) {
      throw new RainError.InvalidConfig(
        `Auth Pull chains [${unexpected.join(", ")}] are not Auth Pull chains for this configuration's environment`,
      );
    }
    for (const chainId of chains) {
      const address = validateAndChecksum(
        config.tokenAddresses[chainId] ?? "",
        `Auth Pull token contract for chainId=${chainId}`,
      );
      if (address.toLowerCase() === ZERO_ADDRESS) {
        throw new RainError.InvalidConfig(
          `Invalid Auth Pull token contract for chainId=${chainId}: ${address}`,
        );
      }
    }
    if (!chains.some((c) => this.#rpcEndpoints[c])) {
      throw new RainError.InvalidConfig("No RPC endpoint configured for any trusted Auth Pull chain");
    }
  }
}
