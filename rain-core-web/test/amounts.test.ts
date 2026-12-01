import { describe, expect, it } from "vitest";
import { RainError } from "../src/core/RainError";
import {
  compareDecimals,
  fromBaseUnits,
  MAX_UINT256,
  normalizeDecimal,
  toBaseUnits,
} from "../src/utils/amounts";

describe("toBaseUnits", () => {
  it("scales exactly", () => {
    expect(toBaseUnits("1.5", 6)).toBe(1_500_000n);
    expect(toBaseUnits("100", 6)).toBe(100_000_000n);
    expect(toBaseUnits("0.000001", 6)).toBe(1n);
    expect(toBaseUnits("1", 18)).toBe(10n ** 18n);
    expect(toBaseUnits("250.0000000", 6)).toBe(250_000_000n);
    expect(toBaseUnits("1e-6", 6)).toBe(1n);
    expect(toBaseUnits("1.5E3", 0)).toBe(1500n);
    expect(toBaseUnits(" 2 ", 0)).toBe(2n);
  });

  it("rejects an amount finer than the token's scale instead of truncating", () => {
    expect(() => toBaseUnits("1.2345678", 6)).toThrow(RainError.InvalidAmount);
  });

  it("rejects numbers, negatives, junk and out-of-range decimals", () => {
    expect(() => toBaseUnits(1.5 as unknown as string, 6)).toThrow(RainError.InvalidAmount);
    expect(() => toBaseUnits("-1", 6)).toThrow(/must not be negative/);
    expect(() => toBaseUnits("0x10", 6)).toThrow(RainError.InvalidAmount);
    expect(() => toBaseUnits("", 6)).toThrow(RainError.InvalidAmount);
    expect(() => toBaseUnits("1", 78)).toThrow(/decimals/);
    expect(() => toBaseUnits("1", -1)).toThrow(/decimals/);
  });

  it("rejects values past uint256", () => {
    expect(toBaseUnits(MAX_UINT256.toString(), 0)).toBe(MAX_UINT256);
    expect(() => toBaseUnits((MAX_UINT256 + 1n).toString(), 0)).toThrow(/uint256/);
  });
});

describe("fromBaseUnits", () => {
  it("formats with trailing zeros trimmed", () => {
    expect(fromBaseUnits(1_500_000n, 6)).toBe("1.5");
    expect(fromBaseUnits(0n, 6)).toBe("0");
    expect(fromBaseUnits(1n, 18)).toBe("0.000000000000000001");
    expect(fromBaseUnits(42n, 0)).toBe("42");
    expect(fromBaseUnits(-1_000_000n, 6)).toBe("-1");
  });
});

describe("decimal helpers", () => {
  it("normalizes and compares exactly", () => {
    expect(normalizeDecimal("01.500")).toBe("1.5");
    expect(normalizeDecimal("1e3")).toBe("1000");
    expect(compareDecimals("0.1", "0.10")).toBe(0);
    expect(compareDecimals("1", "0.999999999999999999999")).toBe(1);
    expect(compareDecimals("2e-3", "0.003")).toBe(-1);
  });
});
