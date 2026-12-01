import type { NativeCurrency } from "../models/NativeCurrency";

export const SOLANA_MAINNET = 900;
export const SOLANA_DEVNET = 901;
export const SOLANA_TESTNET = 902;
export const SOL_DECIMALS = 9;

// CAIP-2 references: base58 of each cluster's genesis hash, truncated to 32 chars per the spec.
const CAIP2_BY_CHAIN_ID: ReadonlyMap<number, string> = new Map([
  [SOLANA_MAINNET, "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"],
  [SOLANA_TESTNET, "solana:4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z"],
  [SOLANA_DEVNET, "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"],
]);

/**
 * Per-cluster reference data for Solana, keyed by Rain's sentinel chain ids and mapped to the CAIP-2
 * identifiers vendor Solana APIs expect.
 */
export const SolanaChains = {
  nativeCurrency: { symbol: "SOL", name: "Solana", decimals: SOL_DECIMALS } as NativeCurrency,

  isSolana(chainId: number): boolean {
    return CAIP2_BY_CHAIN_ID.has(chainId);
  },

  caip2(chainId: number): string | undefined {
    return CAIP2_BY_CHAIN_ID.get(chainId);
  },

  chainIdForCaip2(caip2: string): number | undefined {
    for (const [id, value] of CAIP2_BY_CHAIN_ID) if (value === caip2) return id;
    return undefined;
  },
};
