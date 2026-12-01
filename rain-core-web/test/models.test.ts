import { describe, expect, it } from "vitest";
import {
  authPullKind,
  RainAuthPullChains,
  RainAuthPullConfig,
  supportedAuthPullChains,
} from "../src/constants/RainAuthPull";
import { TokenRegistry } from "../src/constants/TokenRegistry";
import { RainError } from "../src/core/RainError";
import { Balance } from "../src/models/Balance";
import { NetworkConfig } from "../src/models/NetworkConfig";
import { RainChain } from "../src/models/RainChain";
import { RainTokenAllowance } from "../src/models/RainTokenAllowance";
import { decodeSignatureSalt, parseSignatureExpiry, RainWithdrawAddresses } from "../src/models/RainWithdraw";
import { Token } from "../src/models/Token";
import { validateAndChecksum } from "../src/utils/hex";

describe("RainChain", () => {
  it("carries the native ids and Solana sentinels", () => {
    expect(RainChain.baseSepolia).toBe(84532);
    expect(RainChain.solanaMainnet).toBe(900);
    expect(RainChain.solanaDevnet).toBe(901);
    expect(RainChain.solanaTestnet).toBe(902);
    expect(RainChain.isSolana(901)).toBe(true);
    expect(RainChain.isSolana(8453)).toBe(false);
    expect(RainChain.solanaCaip2(901)).toBe("solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1");
    expect(RainChain.solanaCaip2(1)).toBeUndefined();
  });
});

describe("Token", () => {
  it("compares contract addresses case-insensitively", () => {
    expect(Token.equals(Token.contract("0xAbC"), Token.contract("0xabc"))).toBe(true);
    expect(Token.equals(Token.native, Token.contract("0xabc"))).toBe(false);
    expect(Token.normalizedAddress(Token.native)).toBeUndefined();
  });
});

describe("Balance", () => {
  it("derives exact display fields", () => {
    const b = Balance.create({
      token: Token.native,
      chainId: 1,
      rawAmount: 1_500_000_000_000_000_000n,
      decimals: 18,
    });
    expect(b.decimalAmount).toBe("1.5");
    expect(b.formatted).toBe("1.5");
  });

  it("refuses decimals it cannot format", () => {
    const init = { token: Token.native, chainId: 1, rawAmount: 1n };
    expect(() => Balance.create({ ...init, decimals: 256 })).toThrow(/decimals/);
    expect(() => Balance.create({ ...init, decimals: -1 })).toThrow(/decimals/);
  });
});

describe("RainTokenAllowance", () => {
  const base = { chainId: 84532, tokenAddress: "0x1", owner: "0x2", spender: "0x3", decimals: 6 };
  it("flags unlimited and zero and checks coverage exactly", () => {
    expect(
      RainTokenAllowance.create({ ...base, rawAmount: RainTokenAllowance.UNLIMITED_RAW_AMOUNT }).isUnlimited,
    ).toBe(true);
    expect(RainTokenAllowance.create({ ...base, rawAmount: 0n }).isZero).toBe(true);
    const a = RainTokenAllowance.create({ ...base, rawAmount: 5_000_000n });
    expect(a.covers("5")).toBe(true);
    expect(a.covers("5.000001")).toBe(false);
    expect(a.covers("1.0000001")).toBe(false);
    expect(a.covers("-1")).toBe(false);
  });
});

describe("RainWithdrawAddresses", () => {
  it("checksums and rejects malformed addresses", () => {
    const v = RainWithdrawAddresses.validated({
      proxyAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      controllerAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      tokenAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      recipientAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    });
    expect(v.proxyAddress).toBe("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
    expect(() => RainWithdrawAddresses.validated({ ...v, recipientAddress: "0x123" })).toThrow(
      /Invalid recipientAddress format/,
    );
  });

  it("validateAndChecksum rejects a wrong mixed-case checksum", () => {
    expect(() => validateAndChecksum("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02914", "a")).toThrow(/checksum/);
    expect(validateAndChecksum("0X833589FCD6EDB6E08F4C7C32D4F71B54BDA02913", "a")).toBe(
      "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    );
  });
});

describe("RainAdminSignature parsing", () => {
  it("decodes a 32-byte base64 salt and rejects others", () => {
    const salt = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
    expect(decodeSignatureSalt(salt)).toHaveLength(32);
    expect(() => decodeSignatureSalt("not base64!")).toThrow(/not valid base64/);
    expect(() => decodeSignatureSalt(btoa("short"))).toThrow(/must be 32 bytes/);
  });

  it("parses unix seconds and ISO-8601 with Z or an offset", () => {
    expect(parseSignatureExpiry("1784912091")).toBe(1784912091n);
    expect(parseSignatureExpiry(" 2026-07-24T16:54:51Z ")).toBe(1784912091n);
    expect(parseSignatureExpiry("2026-07-24T18:54:51+02:00")).toBe(1784912091n);
    expect(parseSignatureExpiry("2026-07-24T16:54:51.500Z")).toBe(1784912091n);
    expect(() => parseSignatureExpiry("2026-07-24")).toThrow(RainError.InvalidConfig);
    expect(() => parseSignatureExpiry("")).toThrow(RainError.InvalidConfig);
    expect(() => parseSignatureExpiry("-5")).toThrow(/before the unix epoch/);
  });
});

describe("Auth Pull", () => {
  it("matches the native environment sets and canonical USDC contracts", () => {
    expect(RainAuthPullChains.sandbox).toEqual([84532, 421614]);
    expect(RainAuthPullChains.production).toEqual([8453, 42161]);
    const sandbox = RainAuthPullConfig.sandbox();
    expect(sandbox.tokenAddresses[84532]).toBe("0x036CbD53842c5426634e7929541eC2318f3dCF7e");
    expect(authPullKind(sandbox)).toBe("sandbox");
    expect([...supportedAuthPullChains("custom")].sort()).toEqual([421614, 42161, 8453, 84532].sort());
  });

  it("has a USDC registry entry on every Auth Pull chain", () => {
    for (const chainId of [...RainAuthPullChains.sandbox, ...RainAuthPullChains.production]) {
      expect(TokenRegistry.tokensFor(chainId).some((t) => t.symbol === "USDC")).toBe(true);
    }
  });

  it("keeps every EVM registry address EIP-55 valid", () => {
    const evmTokens = TokenRegistry.chainIds()
      .flatMap((chainId) => TokenRegistry.tokensFor(chainId))
      .filter((token) => token.address.startsWith("0x"));
    for (const token of evmTokens) {
      expect(() => validateAndChecksum(token.address, `${token.symbol} on ${token.chainId}`)).not.toThrow();
    }
  });

  it("carries the on-chain decimals of Polygon rUSD, Base DKUSD and Avalanche FRNT", () => {
    const decimals = (chainId: number, symbol: string) =>
      TokenRegistry.tokensFor(chainId).find((t) => t.symbol === symbol)?.decimals;
    expect([decimals(137, "rUSD"), decimals(8453, "DKUSD"), decimals(43114, "FRNT")]).toEqual([18, 6, 6]);
  });
});

describe("NetworkConfig", () => {
  it("parses eip155 ids and renders CAIP-2", () => {
    const c = NetworkConfig.fromEip155("eip155:137", "https://polygon");
    expect(c.chainId).toBe(137);
    expect(NetworkConfig.caip2(c)).toBe("eip155:137");
    expect(NetworkConfig.caip2({ chainId: 900, rpcUrl: "x" })).toBe(
      "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
    );
    expect(() => NetworkConfig.fromEip155("137", "x")).toThrow(RainError.InvalidConfig);
  });
});
