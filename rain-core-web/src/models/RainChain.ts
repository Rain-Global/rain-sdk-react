import { SOLANA_DEVNET, SOLANA_MAINNET, SOLANA_TESTNET, SolanaChains } from "../constants/SolanaChains";

/**
 * Chain ids for the networks Rain supports out of the box. EVM chains use EIP-155 ids. Solana has
 * none, so the SDK uses Rain's own: 900 mainnet-beta and 901 devnet (the values the Rain issuing API
 * returns), and 902 for testnet (SDK-internal).
 */
export const RainChain = {
  avalancheMainnet: 43114,
  avalancheTestnet: 43113,
  baseMainnet: 8453,
  baseSepolia: 84532,
  arbitrumMainnet: 42161,
  arbitrumSepolia: 421614,
  solanaMainnet: SOLANA_MAINNET,
  solanaDevnet: SOLANA_DEVNET,
  solanaTestnet: SOLANA_TESTNET,

  /** True when `chainId` is one of Rain's Solana sentinel ids. */
  isSolana(chainId: number): boolean {
    return SolanaChains.isSolana(chainId);
  },

  /** The CAIP-2 id of a Solana sentinel (`solana:<genesis>`), or `undefined` for any other chain. */
  solanaCaip2(chainId: number): string | undefined {
    return SolanaChains.caip2(chainId);
  },
} as const;
