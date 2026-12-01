/**
 * A token the SDK reads balances for and scales amounts by: an ERC-20 contract on an EVM chain, or an
 * SPL mint on Solana. Seeded from the built-in registry, extendable with `registerTokens`, and
 * returned by `RainSdk.tokenMetadata`.
 */
export interface TokenInfo {
  /** EIP-155 id, or 900–902 for the Solana clusters. */
  readonly chainId: number;
  /** Contract address, or the SPL mint on Solana. */
  readonly address: string;
  /** `null` when an enriched token's `symbol()` read failed. */
  readonly symbol: string | null;
  readonly decimals: number;
  readonly name?: string | null | undefined;
}
