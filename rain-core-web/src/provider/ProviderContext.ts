import type { ChainReader } from "../services/chain-reader/EvmChainReader";
import type { JsonRpcClient } from "../services/chain-reader/JsonRpcClient";
import type { RainSolanaSupport } from "../services/solana/RainSolanaSupport";
import type { TokenMetadataStore } from "../services/token-store/TokenMetadataStore";

/**
 * Vendor-free infrastructure core builds once from the configured RPC endpoints and hands to each
 * descriptor's `create`. A host's own descriptor needs only `rpcEndpoints`; the rest is adapter API.
 */
export interface ProviderContext {
  readonly rpcEndpoints: Readonly<Record<number, string>>;
  /** @internal Adapter API. */
  readonly tokenStore: TokenMetadataStore;
  /** @internal Adapter API. */
  readonly evmChainReader: ChainReader;
  /** @internal Adapter API. */
  readonly jsonRpcClient: JsonRpcClient;
  /** @internal Adapter API. */
  readonly solanaSupport: RainSolanaSupport;
}
