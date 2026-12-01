import { RainError } from "../core/RainError";

/** The token decimals any money path accepts: uint256 max is ~1.16e77. */
export const MAX_DECIMALS = 77;
export const MAX_UINT256: bigint = (1n << 256n) - 1n;

const DECIMAL_LITERAL = /^\+?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;

/** A human amount: a decimal string such as `"1.5"`. A `number` is refused (it loses precision). */
export type DecimalAmount = string;

/** True when `decimals` is an integer in 0…77. */
export function isValidDecimals(decimals: number): boolean {
  return Number.isInteger(decimals) && decimals >= 0 && decimals <= MAX_DECIMALS;
}

interface ParsedDecimal {
  /** All significant digits, no point. */
  digits: bigint;
  /** Power of ten to divide `digits` by. Negative means multiply. */
  scale: number;
}

function parse(amount: unknown): ParsedDecimal {
  if (typeof amount !== "string") {
    throw new RainError.InvalidAmount(
      String(amount),
      'amount must be a decimal string such as "1.5"; numbers lose precision',
    );
  }
  const trimmed = amount.trim();
  if (trimmed.startsWith("-")) throw new RainError.InvalidAmount(amount, "amount must not be negative");
  const match = DECIMAL_LITERAL.exec(trimmed);
  if (!match) throw new RainError.InvalidAmount(amount, "not a decimal number");
  const whole = match[1] ?? "0";
  const fraction = match[2] ?? "";
  const exponent = match[3] ? Number.parseInt(match[3], 10) : 0;
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 1000) {
    throw new RainError.InvalidAmount(amount, "exponent out of range");
  }
  return { digits: BigInt(whole + fraction), scale: fraction.length - exponent };
}

/**
 * Converts a human amount to base units exactly. Throws `InvalidAmount` (RAIN_406) for a non-string,
 * a negative value, an amount finer than the token's decimals, or one past uint256.
 */
export function toBaseUnits(amount: DecimalAmount, decimals: number): bigint {
  if (!isValidDecimals(decimals)) {
    throw new RainError.InvalidAmount(String(amount), `token decimals must be within 0..77, got ${decimals}`);
  }
  const { digits, scale } = parse(amount);
  const shift = decimals - scale;
  let baseUnits: bigint;
  if (shift >= 0) {
    baseUnits = digits * 10n ** BigInt(shift);
  } else {
    const divisor = 10n ** BigInt(-shift);
    if (digits % divisor !== 0n) {
      throw new RainError.InvalidAmount(
        amount,
        `amount has fractional base units for a ${decimals}-decimal token`,
      );
    }
    baseUnits = digits / divisor;
  }
  if (baseUnits > MAX_UINT256) {
    throw new RainError.InvalidAmount(amount, "amount exceeds the maximum ERC-20 uint256 value");
  }
  return baseUnits;
}

/** Base units to a plain decimal string with trailing zeros trimmed (`1500000n, 6` → `"1.5"`). */
export function fromBaseUnits(raw: bigint, decimals: number): string {
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  if (decimals === 0) return `${negative ? "-" : ""}${abs}`;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const fraction = (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

/** Normalizes a decimal string (`"01.500"` → `"1.5"`), or throws `InvalidAmount`. */
export function normalizeDecimal(amount: DecimalAmount): string {
  const { digits, scale } = parse(amount);
  if (scale <= 0) return (digits * 10n ** BigInt(-scale)).toString();
  return fromBaseUnits(digits, scale);
}

/** Exact comparison of two decimal strings: -1, 0 or 1. */
export function compareDecimals(a: DecimalAmount, b: DecimalAmount): number {
  const pa = parse(a);
  const pb = parse(b);
  const scale = Math.max(pa.scale, pb.scale);
  const va = pa.digits * 10n ** BigInt(scale - pa.scale);
  const vb = pb.digits * 10n ** BigInt(scale - pb.scale);
  return va === vb ? 0 : va < vb ? -1 : 1;
}

/** True for a positive decimal string. */
export function isPositiveDecimal(amount: DecimalAmount): boolean {
  return parse(amount).digits > 0n;
}
