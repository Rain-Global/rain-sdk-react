import { RainError } from "../core/RainError";
import { fromBaseUnits } from "../utils/amounts";
import type { Token } from "./Token";

/**
 * A token balance with exact base-unit precision plus resolved display metadata. `rawAmount` is
 * never lossy; `decimalAmount` and `formatted` are derived from it.
 */
export interface Balance {
  readonly token: Token;
  /** The chain the balance was read on, so merged cross-chain lists stay self-describing. */
  readonly chainId: number;
  /** Exact balance in the token's smallest unit. */
  readonly rawAmount: bigint;
  readonly decimals: number;
  readonly symbol?: string | undefined;
  readonly name?: string | undefined;
  /** `rawAmount / 10^decimals`, exact, as a decimal string. */
  readonly decimalAmount: string;
  /** Display string with trailing zeros trimmed (e.g. `"1.5"`). */
  readonly formatted: string;
}

export interface BalanceInit {
  token: Token;
  chainId: number;
  rawAmount: bigint;
  decimals: number;
  symbol?: string | undefined;
  name?: string | undefined;
}

export const Balance = {
  create(init: BalanceInit): Balance {
    if (!Number.isInteger(init.decimals) || init.decimals < 0 || init.decimals > 255) {
      throw new RainError.InternalError(`Unusable token decimals: ${init.decimals}`);
    }
    const decimalAmount = fromBaseUnits(init.rawAmount, init.decimals);
    return { ...init, decimalAmount, formatted: decimalAmount };
  },
} as const;
