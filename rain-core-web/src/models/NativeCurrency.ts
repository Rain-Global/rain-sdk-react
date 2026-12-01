/** A chain's native currency (ETH on Ethereum, SOL on Solana). */
export interface NativeCurrency {
  readonly symbol: string;
  readonly name: string;
  /** 18 on every EVM chain, 9 for SOL. */
  readonly decimals: number;
}
