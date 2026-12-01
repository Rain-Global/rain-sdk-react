import { describe, expect, it } from "vitest";
import { TokenInfoValidation } from "../src/services/token-store/TokenInfoValidation";
import { TokenMetadataStore } from "../src/services/token-store/TokenMetadataStore";
import { MockChainReader } from "./helpers";

const UNKNOWN = "0x3333333333333333333333333333333333333333";

describe("TokenInfoValidation", () => {
  it("accepts lowercase, uppercase and correctly checksummed EVM addresses and a 32-byte Solana mint", () => {
    expect(TokenInfoValidation.isValidAddress(8453, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913")).toBe(true);
    expect(TokenInfoValidation.isValidAddress(8453, "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913")).toBe(true);
    expect(TokenInfoValidation.isValidAddress(901, "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU")).toBe(
      true,
    );
  });

  it("rejects a bad checksum, a missing 0x and a short Solana mint", () => {
    expect(TokenInfoValidation.isValidAddress(8453, "0x833589FCD6eDb6E08f4c7C32D4f71b54bdA02913")).toBe(
      false,
    );
    expect(TokenInfoValidation.isValidAddress(8453, "833589fcd6edb6e08f4c7c32d4f71b54bda02913")).toBe(false);
    expect(TokenInfoValidation.isValidAddress(901, "4zMMC9srt5Ri5X14")).toBe(false);
  });

  it("checks the whole list before storing anything", () => {
    const store = new TokenMetadataStore(new MockChainReader());
    expect(() =>
      store.register([
        { chainId: 8453, address: UNKNOWN, symbol: "OK", decimals: 6 },
        { chainId: 8453, address: "0x4444444444444444444444444444444444444444", symbol: "BAD", decimals: 78 },
      ]),
    ).toThrow(/RAIN_102/);
    expect(store.registeredTokens(8453).some((t) => t.address === UNKNOWN)).toBe(false);
  });
});

describe("TokenMetadataStore", () => {
  it("resolves registry tokens without a chain read and refuses to override them", async () => {
    const reader = new MockChainReader();
    const store = new TokenMetadataStore(reader);
    store.register([
      { chainId: 8453, address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", symbol: "X", decimals: 18 },
    ]);
    const info = await store.resolvedTokenInfo(8453, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(info).toMatchObject({ symbol: "USDC", decimals: 6 });
  });

  it("enriches an unknown token from the chain once and caches it", async () => {
    const reader = new MockChainReader();
    reader.decimals.set(UNKNOWN, 8);
    const store = new TokenMetadataStore(reader);
    expect(await store.resolvedTokenInfo(8453, UNKNOWN)).toMatchObject({
      decimals: 8,
      symbol: "TKN",
      name: "Token",
    });
    reader.decimals.set(UNKNOWN, new Error("rpc down"));
    expect(await store.decimals(8453, UNKNOWN)).toBe(8);
  });

  it("is strict when decimals cannot be read, lenient for display", async () => {
    const store = new TokenMetadataStore(new MockChainReader());
    expect(await store.resolvedTokenInfo(8453, UNKNOWN)).toBeNull();
    expect((await store.tokenInfo(8453, UNKNOWN)).decimals).toBe(18);
  });

  it("refuses chain decimals outside 0...77 and does not cache them", async () => {
    const reader = new MockChainReader();
    reader.decimals.set(UNKNOWN, 200);
    const store = new TokenMetadataStore(reader);
    await expect(store.resolvedTokenInfo(8453, UNKNOWN)).rejects.toMatchObject({ code: "RAIN_102" });
    reader.decimals.set(UNKNOWN, 6);
    expect(await store.decimals(8453, UNKNOWN)).toBe(6);
  });

  it("shows 18 decimals for a token whose chain decimals lie outside 0...77", async () => {
    const reader = new MockChainReader();
    reader.decimals.set(UNKNOWN, 200);
    expect((await new TokenMetadataStore(reader).tokenInfo(8453, UNKNOWN)).decimals).toBe(18);
  });

  it("resolves Solana from registered tokens only", async () => {
    const store = new TokenMetadataStore(new MockChainReader());
    const mint = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
    expect(await store.resolvedTokenInfo(901, mint)).toBeNull();
    store.register([{ chainId: 901, address: mint, symbol: "USDC", decimals: 6 }]);
    expect(await store.decimals(901, mint)).toBe(6);
  });
});
