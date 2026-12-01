import { fromBaseUnits, MAX_UINT256, toBaseUnits } from "../utils/amounts";

/**
 * An ERC-20 allowance: how much of `owner`'s balance `spender` may still move. `rawAmount` is exact;
 * gate on `isUnlimited` before rendering a number.
 */
export interface RainTokenAllowance {
  readonly chainId: number;
  readonly tokenAddress: string;
  readonly owner: string;
  /** The user's collateral contract, for Auth Pull. */
  readonly spender: string;
  readonly rawAmount: bigint;
  readonly decimals: number;
  /** Exactly uint256 max, the value an approval without an amount sets. */
  readonly isUnlimited: boolean;
  /** Nothing approved: after a revoke, or before any approval. */
  readonly isZero: boolean;
  readonly decimalAmount: string;
  readonly formatted: string;
  /**
   * Whether `amount` (a decimal string at this token's decimals) is still covered. An amount that
   * cannot be represented is `false`, meaning "do not rely on this allowance".
   */
  covers(amount: string): boolean;
}

export interface RainTokenAllowanceInit {
  chainId: number;
  tokenAddress: string;
  owner: string;
  spender: string;
  rawAmount: bigint;
  decimals: number;
}

export const RainTokenAllowance = {
  /** The maximum uint256, the value an unlimited approval sets. */
  UNLIMITED_RAW_AMOUNT: MAX_UINT256,

  create(init: RainTokenAllowanceInit): RainTokenAllowance {
    const decimalAmount = fromBaseUnits(init.rawAmount, init.decimals);
    return {
      ...init,
      isUnlimited: init.rawAmount === MAX_UINT256,
      isZero: init.rawAmount === 0n,
      decimalAmount,
      formatted: decimalAmount,
      covers(amount: string): boolean {
        try {
          return init.rawAmount >= toBaseUnits(amount, init.decimals);
        } catch {
          return false;
        }
      },
    };
  },
} as const;
