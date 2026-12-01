import { SolanaChains } from "../constants/SolanaChains";
import { RainError } from "../core/RainError";

/**
 * A chain the SDK talks to: id, RPC endpoint and an optional display name. An alternative to the
 * plain `{ chainId: url }` map for hosts that hold CAIP-2 ids.
 */
export interface NetworkConfig {
  readonly chainId: number;
  readonly rpcUrl: string;
  readonly networkName?: string | undefined;
}

export const NetworkConfig = {
  /** CAIP-2 id: `eip155:<id>`, or `solana:<genesis>` for a Solana sentinel. */
  caip2(config: NetworkConfig): string {
    return SolanaChains.caip2(config.chainId) ?? `eip155:${config.chainId}`;
  },

  /** Builds a config from `"eip155:<id>"`; throws `InvalidConfig` otherwise. */
  fromEip155(eip155ChainId: string, rpcUrl: string, networkName?: string): NetworkConfig {
    const match = /^eip155:(\d+)$/.exec(eip155ChainId);
    if (!match?.[1]) {
      throw new RainError.InvalidConfig(
        `Invalid EIP-155 chain ID format: ${eip155ChainId}. Expected 'eip155:<chainId>'`,
      );
    }
    return { chainId: Number.parseInt(match[1], 10), rpcUrl, networkName };
  },
} as const;
