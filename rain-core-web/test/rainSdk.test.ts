import { describe, expect, it, vi } from "vitest";
import { RainAuthPullConfig } from "../src/constants/RainAuthPull";
import { RainSdk } from "../src/core/RainSdk";
import { Capability } from "../src/provider/Capability";
import type { ProviderDescriptor } from "../src/provider/ProviderDescriptor";
import { JsonRpcClient } from "../src/services/chain-reader/JsonRpcClient";
import { BASE_SEPOLIA_USDC, mockWallet, rpcFetch, WALLET, word } from "./helpers";

function descriptor(id: string, capabilities: Capability[] = [], create = vi.fn(async () => mockWallet())) {
  return { id, capabilities: new Set(capabilities), create, close: vi.fn() } satisfies ProviderDescriptor;
}

const endpoints = { 84532: "https://sepolia.base.org" };

describe("RainSdk.builder().build()", () => {
  it("requires at least one valid RPC endpoint", async () => {
    await expect(RainSdk.builder().build()).rejects.toMatchObject({ code: "RAIN_102" });
    await expect(RainSdk.builder().rpcEndpoints({ 1: "ftp://x" }).build()).rejects.toMatchObject({
      code: "RAIN_102",
    });
    await expect(RainSdk.builder().rpcEndpoints({ 0: "https://x.y" }).build()).rejects.toMatchObject({
      code: "RAIN_102",
    });
  });

  it("refuses an http RPC endpoint except on loopback", async () => {
    await expect(
      RainSdk.builder().rpcEndpoints({ 1: "http://rpc.example.com" }).build(),
    ).rejects.toMatchObject({ code: "RAIN_102" });
    await expect(
      RainSdk.builder().rpcEndpoints({ 1: "http://localhost:8545" }).build(),
    ).resolves.toBeDefined();
  });

  it("accepts a NetworkConfig list", async () => {
    const sdk = await RainSdk.builder()
      .rpcEndpoints([{ chainId: 84532, rpcUrl: "https://sepolia.base.org" }])
      .build();
    await expect(sdk.tokenMetadata(84532, BASE_SEPOLIA_USDC)).resolves.toMatchObject({ symbol: "USDC" });
  });

  it("refuses to register both the Rain wallet and Turnkey", async () => {
    const build = RainSdk.builder()
      .rpcEndpoints(endpoints)
      .register(descriptor("rain"))
      .register(descriptor("turnkey"))
      .build();
    await expect(build).rejects.toThrow(/cannot both be registered/);
  });

  it("closes a replaced descriptor at build, keeps its position, and skips re-registering the same instance", async () => {
    const first = descriptor("portal");
    const second = descriptor("portal");
    const other = descriptor("privy");
    const same = descriptor("custom");
    const sdk = await RainSdk.builder()
      .rpcEndpoints(endpoints)
      .register(first)
      .register(other)
      .register(second)
      .register(same)
      .register(same)
      .build();
    expect(first.close).toHaveBeenCalledOnce();
    expect(same.close).not.toHaveBeenCalled();
    expect(sdk.providers.map((p) => p.id)).toEqual(["portal", "privy", "custom"]);
    expect(sdk.providers[0]).toBe(second);
  });

  it("does not close replaced descriptors when the build fails", async () => {
    const first = descriptor("portal");
    await expect(
      RainSdk.builder().register(first).register(descriptor("portal")).build(),
    ).rejects.toMatchObject({ code: "RAIN_102" });
    expect(first.close).not.toHaveBeenCalled();
  });

  it("validates builder-registered tokens", async () => {
    await expect(
      RainSdk.builder()
        .rpcEndpoints(endpoints)
        .registerTokens([{ chainId: 84532, address: "0x12", symbol: "X", decimals: 6 }])
        .build(),
    ).rejects.toMatchObject({ code: "RAIN_102" });
  });

  it("validates the Auth Pull config", async () => {
    expect(() => RainAuthPullConfig.custom(WALLET as never)).toThrow(/no operator address/);
    const prodOnSandbox = RainAuthPullConfig.production();
    await expect(
      RainSdk.builder().rpcEndpoints(endpoints).authPullConfig(prodOnSandbox).build(),
    ).rejects.toThrow(/No RPC endpoint configured for any trusted Auth Pull chain/);
    const wrongChain = RainAuthPullConfig.custom({ 1: BASE_SEPOLIA_USDC });
    await expect(
      RainSdk.builder().rpcEndpoints(endpoints).authPullConfig(wrongChain).build(),
    ).rejects.toThrow(/not Auth Pull chains/);
  });

  it("narrows authPullChainIds to chains with an RPC endpoint", async () => {
    const sdk = await RainSdk.builder()
      .rpcEndpoints(endpoints)
      .authPullConfig(RainAuthPullConfig.sandbox())
      .build();
    expect([...sdk.authPullChainIds]).toEqual([84532]);
    expect((await RainSdk.builder().rpcEndpoints(endpoints).build()).authPullChainIds.size).toBe(0);
  });

  it("routes logs to the host sink", async () => {
    const sink = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const sdk = await RainSdk.builder().rpcEndpoints(endpoints).logger(sink).build();
    sdk.reset();
    expect(sink.info).toHaveBeenCalledWith("Rain SDK: Reset (resolved clients evicted)", undefined);
  });
});

describe("RainSdk registry", () => {
  it("resolves lazily, shares one in-flight resolution and caches the client", async () => {
    const d = descriptor("portal", [Capability.export]);
    const sdk = await RainSdk.builder().rpcEndpoints(endpoints).register(d).build();
    expect(d.create).not.toHaveBeenCalled();
    const [a, b] = await Promise.all([sdk.provider("portal"), sdk.provider("portal")]);
    expect(a).toBe(b);
    expect(d.create).toHaveBeenCalledOnce();
    expect(a.providerId).toBe("portal");
    expect(a.capabilities.has(Capability.export)).toBe(true);
    expect(a.isInitialized).toBe(true);
  });

  it("does not cache a failed resolution", async () => {
    const create = vi.fn().mockRejectedValueOnce(new Error("vendor down")).mockResolvedValue(mockWallet());
    const sdk = await RainSdk.builder()
      .rpcEndpoints(endpoints)
      .register(descriptor("portal", [], create))
      .build();
    await expect(sdk.provider("portal")).rejects.toMatchObject({ code: "RAIN_501" });
    await expect(sdk.provider("portal")).resolves.toBeDefined();
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("throws ProviderNotRegistered for an unknown id or no capability match", async () => {
    const sdk = await RainSdk.builder().rpcEndpoints(endpoints).register(descriptor("portal")).build();
    await expect(sdk.provider("privy")).rejects.toMatchObject({
      kind: "providerNotRegistered",
      code: "RAIN_102",
    });
    await expect(sdk.first((d) => d.capabilities.has(Capability.export))).rejects.toMatchObject({
      kind: "providerNotRegistered",
    });
  });

  it("first() resolves the first match in registration order", async () => {
    const sdk = await RainSdk.builder()
      .rpcEndpoints(endpoints)
      .register(descriptor("portal", [Capability.recovery]))
      .register(descriptor("privy", [Capability.export]))
      .register(descriptor("custom", [Capability.export]))
      .build();
    expect((await sdk.first((d) => d.capabilities.has(Capability.export))).providerId).toBe("privy");
  });

  it("reset() evicts resolved clients so the next call re-creates", async () => {
    const d = descriptor("portal");
    const sdk = await RainSdk.builder().rpcEndpoints(endpoints).register(d).build();
    const a = await sdk.provider("portal");
    sdk.reset();
    const b = await sdk.provider("portal");
    expect(a).not.toBe(b);
    expect(d.create).toHaveBeenCalledTimes(2);
  });

  it("close() is terminal and closes every descriptor once", async () => {
    const d = descriptor("portal");
    const sdk = await RainSdk.builder().rpcEndpoints(endpoints).register(d).build();
    sdk.close();
    sdk.close();
    expect(d.close).toHaveBeenCalledOnce();
    await expect(sdk.provider("portal")).rejects.toMatchObject({ code: "RAIN_101" });
    await expect(sdk.first(() => true)).rejects.toMatchObject({ code: "RAIN_101" });
    await expect(sdk.tokenMetadata(84532, BASE_SEPOLIA_USDC)).rejects.toMatchObject({ code: "RAIN_101" });
    await expect(sdk.registerTokens([])).rejects.toMatchObject({ code: "RAIN_101" });
  });
});

describe("RainSdk wallet-agnostic surface", () => {
  it("tokenMetadata validates the chain and the address, and enriches over RPC", async () => {
    const unknown = "0x3333333333333333333333333333333333333333";
    const { fetchFn } = rpcFetch((_method, params) => {
      const data = (params[0] as { data: string }).data;
      if (data === "0x313ce567") return `0x${word(8)}`;
      throw new Error("execution reverted");
    });
    const sdk = await RainSdk.builder()
      .rpcEndpoints(endpoints)
      .jsonRpcClient(new JsonRpcClient({ fetchFn }))
      .build();
    await expect(sdk.tokenMetadata(1, unknown)).rejects.toThrow(/No RPC endpoint/);
    await expect(sdk.tokenMetadata(84532, "0x12")).rejects.toMatchObject({ code: "RAIN_102" });
    expect(await sdk.tokenMetadata(84532, unknown)).toMatchObject({ decimals: 8, symbol: null });
  });

  it("buildEIP712Message reads the nonce, binds a 32-byte salt and checksums addresses", async () => {
    const { fetchFn } = rpcFetch(() => `0x${word(5)}`);
    const sdk = await RainSdk.builder()
      .rpcEndpoints(endpoints)
      .jsonRpcClient(new JsonRpcClient({ fetchFn }))
      .build();
    const message = await sdk.buildEIP712Message({
      chainId: 84532,
      walletAddress: WALLET,
      addresses: {
        proxyAddress: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
        controllerAddress: "0x5555555555555555555555555555555555555555",
        tokenAddress: BASE_SEPOLIA_USDC.toLowerCase(),
        recipientAddress: "0xfedcbafedcbafedcbafedcbafedcbafedcbafedc",
      },
      amount: "1.5",
      decimals: 6,
    });
    const parsed = JSON.parse(message.message);
    expect(parsed.message).toMatchObject({ amount: "1500000", nonce: "5", asset: BASE_SEPOLIA_USDC });
    expect(parsed.domain.verifyingContract).toBe("0xABcdEFABcdEFabcdEfAbCdefabcdeFABcDEFabCD");
    expect(message.salt).toHaveLength(32);
    expect(parsed.domain.salt).toBe(message.saltHex);
  });

  it("buildTransactionParameters is a zero-value call", async () => {
    const sdk = await RainSdk.builder().rpcEndpoints(endpoints).build();
    expect(
      sdk.buildTransactionParameters({
        walletAddress: WALLET,
        contractAddress: BASE_SEPOLIA_USDC,
        transactionData: "0x12",
      }),
    ).toEqual({
      from: WALLET,
      to: BASE_SEPOLIA_USDC,
      value: "0x0",
      data: "0x12",
    });
  });
});
