import { RainError, RainSdk, Token } from "@rainxyz/core";
import { EvmChainReader, JsonRpcClient, RainSolanaSupport, TokenMetadataStore } from "@rainxyz/core/adapter";
import { describe, expect, it, vi } from "vitest";
import type { PortalClient, PortalClientOptions, PortalTransaction } from "../src/PortalClient";
import { type PortalConfig, PortalProvider } from "../src/PortalProvider";

const EVM = "0x1111111111111111111111111111111111111111";
const RECIPIENT = "0x2222222222222222222222222222222222222222";
const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const ENDPOINTS = { 84532: "https://base-sepolia.test" };
const TX_HASH = `0x${"ab".repeat(32)}`;
const MINED_HASH = `0x${"cd".repeat(32)}`;
const word = (n: number) => n.toString(16).padStart(64, "0");

type Handler = (method: string, params: unknown) => unknown;

function defaultRpc(method: string): unknown {
  switch (method) {
    case "eth_call":
      return "0x";
    case "eth_blockNumber":
      return "0x10";
    case "eth_sendTransaction":
      return TX_HASH;
    case "eth_getTransactionByHash":
      return { hash: TX_HASH };
    default:
      throw new Error(`unexpected ${method}`);
  }
}

function mockPortal(handler: Handler = defaultRpc) {
  const requests: { chainId: string; method: string; params: unknown }[] = [];
  const portal = {
    handler,
    onReady: vi.fn(() => () => undefined),
    request: vi.fn(
      async ({ chainId, method, params }: { chainId: string; method: string; params?: unknown }) => {
        requests.push({ chainId, method, params });
        return portal.handler(method, params);
      },
    ),
    getEip155Address: vi.fn(async () => EVM),
    getAssets: vi.fn(async (): Promise<{ tokenBalances: unknown[] }> => ({ tokenBalances: [] })),
    getTransactions: vi.fn(async (): Promise<PortalTransaction[]> => []),
  };
  return { portal, requests };
}

type MockPortal = ReturnType<typeof mockPortal>["portal"];

class PortalAuthError extends Error {
  code = 320;
}

function provider(config: Partial<PortalConfig> = {}, portals: MockPortal[] = [mockPortal().portal]) {
  const built: PortalClientOptions[] = [];
  const created: PortalClient[] = [];
  const createClient = vi.fn(async (options: PortalClientOptions) => {
    const portal = portals[Math.min(built.length, portals.length - 1)];
    built.push(options);
    if (!portal) throw new Error("no portal");
    return portal as unknown as PortalClient;
  });
  const instance = new PortalProvider(
    { sessionToken: "cst-1", ...config },
    { createClient, onPortalCreated: (portal) => created.push(portal), sleep: async () => undefined },
  );
  return { provider: instance, built, created, createClient };
}

function context(fetchFn: typeof fetch = vi.fn(async () => new Response("{}", { status: 500 }))) {
  const jsonRpc = new JsonRpcClient({ fetchFn });
  const reader = new EvmChainReader(ENDPOINTS, jsonRpc);
  return {
    rpcEndpoints: ENDPOINTS,
    tokenStore: new TokenMetadataStore(reader, [
      { chainId: 84532, address: USDC, symbol: "USDC", decimals: 6, name: "USD Coin" },
    ]),
    evmChainReader: reader,
    jsonRpcClient: jsonRpc,
    solanaSupport: new RainSolanaSupport(ENDPOINTS, jsonRpc),
  };
}

async function wallet(handler: Handler = defaultRpc, config: Partial<PortalConfig> = {}) {
  const mock = mockPortal(handler);
  const built = provider(config, [mock.portal]);
  const adapter = await built.provider.create(context());
  return { ...mock, ...built, adapter };
}

const tx = {
  chainId: 84532,
  from: EVM,
  to: RECIPIENT,
  data: "0x",
  value: "0x1",
};

describe("PortalProvider", () => {
  it("builds Portal with a CAIP-2 RPC map, auto-approve by default and the session token", async () => {
    const built = provider({ chainId: 84532 });
    const rain = await RainSdk.builder().rpcEndpoints(ENDPOINTS).register(built.provider).build();
    const client = await rain.provider("portal");
    expect(built.built[0]).toEqual({
      rpcConfig: { "eip155:84532": "https://base-sepolia.test" },
      authToken: "cst-1",
      autoApprove: true,
      chainId: 84532,
      host: undefined,
    });
    expect(built.created).toHaveLength(1);
    expect(client.providerId).toBe("portal");
    await expect(client.getWalletAddress()).resolves.toBe(EVM);
    expect(built.provider.capabilities).toEqual(new Set(["export", "recovery"]));
  });

  it("refuses an empty session token at create with Unauthorized", async () => {
    const { provider: instance } = provider({ sessionToken: " " });
    await expect(instance.create(context())).rejects.toMatchObject({ kind: "unauthorized" });
  });

  it("reports WalletUnavailable when Portal has no EVM address", async () => {
    const mock = mockPortal();
    mock.portal.getEip155Address.mockResolvedValue("");
    const adapter = await provider({}, [mock.portal]).provider.create(context());
    await expect(adapter.getWalletAddress()).rejects.toMatchObject({ kind: "walletUnavailable" });
  });

  it("requires create before refreshSession or updateSessionToken", async () => {
    const { provider: instance } = provider();
    await expect(instance.refreshSession()).rejects.toMatchObject({ kind: "sdkNotInitialized" });
    await expect(instance.updateSessionToken("cst-2")).rejects.toMatchObject({ kind: "sdkNotInitialized" });
  });

  it("maps Portal auth and revert errors through RainError.from", () => {
    provider();
    expect(RainError.from(new PortalAuthError("expired")).kind).toBe("tokenExpired");
    expect(RainError.from(Object.assign(new Error("bad key"), { code: 202 })).kind).toBe("tokenExpired");
    const credential = Object.assign(new Error("gone"), { name: "PortalCredentialError" });
    expect(RainError.from(credential).kind).toBe("tokenExpired");
    expect(RainError.from(Object.assign(new Error("execution reverted"), { code: 3 })).kind).toBe(
      "transactionSimulationFailed",
    );
  });
});

describe("sends", () => {
  it("simulates, submits and returns a hash the chain already knows", async () => {
    const { adapter, requests } = await wallet();
    await expect(adapter.sendNativeToken(84532, RECIPIENT, "0.5")).resolves.toBe(TX_HASH);
    expect(requests.map((r) => r.method)).toEqual([
      "eth_call",
      "eth_blockNumber",
      "eth_sendTransaction",
      "eth_getTransactionByHash",
    ]);
    expect(requests[2]).toEqual({
      chainId: "eip155:84532",
      method: "eth_sendTransaction",
      params: [{ from: EVM, to: RECIPIENT, data: "0x", value: "0x6f05b59d3b20000" }],
    });
  });

  it("maps a failed pre-flight to TransactionSimulationFailed without submitting", async () => {
    const reverted = Object.assign(new Error("execution reverted"), { code: 3 });
    const { adapter, requests } = await wallet((method) => {
      if (method === "eth_call") throw reverted;
      return defaultRpc(method);
    });
    await expect(adapter.sendTransaction(tx)).rejects.toMatchObject({ kind: "transactionSimulationFailed" });
    expect(requests.some((r) => r.method === "eth_sendTransaction")).toBe(false);
  });

  it("resolves a UserOperation hash to the transaction it was mined in", async () => {
    const { adapter, requests } = await wallet((method) => {
      if (method === "eth_getTransactionByHash") return null;
      if (method === "eth_getLogs") return [{ transactionHash: MINED_HASH, data: `0x${word(7)}${word(1)}` }];
      return defaultRpc(method);
    });
    await expect(adapter.sendTransaction(tx)).resolves.toBe(MINED_HASH);
    expect(requests.find((r) => r.method === "eth_getLogs")?.params).toEqual([
      {
        fromBlock: "0x10",
        toBlock: "latest",
        address: [
          "0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789",
          "0x0000000071727De22E5E9d8BAf0edAc6f37da032",
          "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108",
        ],
        topics: ["0x49628fd1471006c1482da88028e9ce4dbb080b815c9b0344d39e5a8e6ec1419f", TX_HASH],
      },
    ]);
  });

  it("fails a reverted UserOperation with the mined transaction id", async () => {
    const { adapter } = await wallet((method) => {
      if (method === "eth_getTransactionByHash") return null;
      if (method === "eth_getLogs") return [{ transactionHash: MINED_HASH, data: `0x${word(7)}${word(0)}` }];
      return defaultRpc(method);
    });
    const error = await adapter.sendTransaction(tx).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RainError.TransactionSimulationFailed);
    expect((error as RainError.TransactionSimulationFailed).transactionId).toBe(MINED_HASH);
  });

  it("returns Portal's hash when nothing resolves within the lookup window", async () => {
    const { adapter, requests } = await wallet((method) => {
      if (method === "eth_getTransactionByHash") return null;
      if (method === "eth_getLogs") return [];
      return defaultRpc(method);
    });
    await expect(adapter.sendTransaction(tx)).resolves.toBe(TX_HASH);
    expect(requests.filter((r) => r.method === "eth_getLogs")).toHaveLength(20);
  });

  it("encodes an ERC-20 transfer to the token contract", async () => {
    const { adapter, requests } = await wallet();
    await adapter.sendToken({
      chainId: 84532,
      contractAddress: USDC,
      toAddress: RECIPIENT,
      amount: "1.5",
      decimals: 6,
    });
    expect(requests.find((r) => r.method === "eth_sendTransaction")?.params).toEqual([
      {
        from: EVM,
        to: USDC,
        value: "0x0",
        data: `0xa9059cbb${word(0).slice(0, 24)}${RECIPIENT.slice(2)}${word(1_500_000)}`,
      },
    ]);
  });

  it("refuses a zero amount before touching Portal", async () => {
    const { adapter, requests } = await wallet();
    await expect(adapter.sendNativeToken(84532, RECIPIENT, "0")).rejects.toMatchObject({
      kind: "invalidAmount",
    });
    expect(requests).toHaveLength(0);
  });

  it("signs typed data with eth_signTypedData_v4", async () => {
    const { adapter, requests } = await wallet(() => "0xsig");
    await expect(adapter.signTypedData(84532, EVM, '{"a":1}')).resolves.toBe("0xsig");
    expect(requests[0]).toEqual({
      chainId: "eip155:84532",
      method: "eth_signTypedData_v4",
      params: [EVM, '{"a":1}'],
    });
  });

  it("quotes estimateGas × gasPrice in native units", async () => {
    const { adapter } = await wallet((method) => (method === "eth_estimateGas" ? "0x5208" : "0x3b9aca00"));
    await expect(adapter.estimateTransactionFee(tx)).resolves.toBe("0.000021");
  });
});

describe("reads", () => {
  it("returns the native balance plus non-zero Portal token balances, enriched from the token store", async () => {
    const { adapter, portal } = await wallet((method) =>
      method === "eth_getBalance" ? "0xde0b6b3a7640000" : null,
    );
    portal.getAssets.mockResolvedValue({
      tokenBalances: [
        {
          balance: "2.5",
          decimals: 6,
          name: "x",
          rawBalance: "2500000",
          symbol: "x",
          metadata: { tokenAddress: USDC },
        },
        {
          balance: "0",
          decimals: 6,
          name: "z",
          rawBalance: "0",
          symbol: "z",
          metadata: { tokenAddress: RECIPIENT },
        },
        { balance: "1", decimals: 6, name: "n", rawBalance: "1", symbol: "n", metadata: {} },
      ],
    });
    const balances = await adapter.getBalances(84532);
    expect(balances.map((b) => [b.token, b.decimalAmount, b.symbol])).toEqual([
      [Token.native, "1", "ETH"],
      [Token.contract(USDC), "2.5", "USDC"],
    ]);
    expect(portal.getAssets).toHaveBeenCalledWith("eip155:84532");
  });

  it("reads an ERC-20 balance through Portal's eth_call", async () => {
    const { adapter, requests } = await wallet(() => `0x${word(1_000_000)}`);
    const balance = await adapter.getBalance(84532, Token.contract(USDC));
    expect(balance.decimalAmount).toBe("1");
    expect(requests[0]?.params).toEqual([
      { to: USDC, data: `0x70a08231${word(0).slice(0, 24)}${EVM.slice(2)}` },
      "latest",
    ]);
  });

  it("wraps a failed ERC-20 read as ProviderError, never a simulation failure", async () => {
    const { adapter } = await wallet(() => {
      throw Object.assign(new Error("execution reverted"), { code: 3 });
    });
    await expect(adapter.getBalance(84532, Token.contract(USDC))).rejects.toMatchObject({
      kind: "providerError",
    });
  });

  it("maps Portal history rows, preferring Portal's value and falling back to the raw amount", async () => {
    const { adapter, portal } = await wallet();
    portal.getTransactions.mockResolvedValue([
      {
        hash: "0x01",
        from: EVM,
        to: RECIPIENT,
        chainId: 84532,
        value: 0.1,
        asset: "ETH",
        category: "external",
        blockNum: "0x10",
        uniqueId: "u1",
        metadata: { blockTimestamp: "2026-07-26T12:34:56.789Z" },
      },
      {
        hash: "0x02",
        from: EVM,
        chainId: 84532,
        value: null,
        asset: null,
        category: "erc20",
        rawContract: { address: USDC, decimal: null, value: "0x16e360" },
      },
    ]);
    const rows = await adapter.getTransactions({ chainId: 84532, limit: 5, offset: 0, order: "desc" });
    expect(portal.getTransactions).toHaveBeenCalledWith("eip155:84532", 5, 0, "desc");
    expect(rows[0]).toMatchObject({
      hash: "0x01",
      value: "0.1",
      asset: "ETH",
      timestamp: "2026-07-26T12:34:56Z",
      category: "external",
    });
    expect(rows[1]).toMatchObject({
      value: "1.5",
      rawValue: "1500000",
      decimals: 6,
      asset: "USDC",
      tokenAddress: USDC,
    });
  });
});

describe("session", () => {
  it("re-mints on a rejected token, rebuilds the client and retries the call once", async () => {
    const first = mockPortal();
    first.portal.getEip155Address.mockRejectedValue(new PortalAuthError("expired"));
    const second = mockPortal();
    const onSessionTokenNeeded = vi.fn(async () => "cst-2");
    const built = provider({ onSessionTokenNeeded }, [first.portal, second.portal]);
    const adapter = await built.provider.create(context());
    const states: string[] = [];
    built.provider.sessionState.subscribe((state) => states.push(state));

    await expect(adapter.getWalletAddress()).resolves.toBe(EVM);
    expect(onSessionTokenNeeded).toHaveBeenCalledTimes(1);
    expect(built.built.map((options) => options.authToken)).toEqual(["cst-1", "cst-2"]);
    expect(built.created).toEqual([first.portal, second.portal]);
    expect(states).toEqual(["unknown", "refreshing", "active"]);
  });

  it("single-flights the re-mint across concurrent failing calls", async () => {
    const first = mockPortal();
    first.portal.getEip155Address.mockRejectedValue(new PortalAuthError("expired"));
    const second = mockPortal();
    let release: (token: string) => void = () => undefined;
    const onSessionTokenNeeded = vi.fn(() => new Promise<string>((resolve) => (release = resolve)));
    const built = provider({ onSessionTokenNeeded }, [first.portal, second.portal]);
    const adapter = await built.provider.create(context());

    const calls = Promise.all([adapter.getWalletAddress(), adapter.getWalletAddress()]);
    await vi.waitFor(() => expect(onSessionTokenNeeded).toHaveBeenCalled());
    release("cst-2");
    await expect(calls).resolves.toEqual([EVM, EVM]);
    expect(onSessionTokenNeeded).toHaveBeenCalledTimes(1);
  });

  it("expires without a re-mint hook and fires onSessionExpired once per dead token", async () => {
    const onSessionExpired = vi.fn();
    const { adapter, portal, provider: instance } = await wallet(defaultRpc, { onSessionExpired });
    portal.getEip155Address.mockRejectedValue(new PortalAuthError("expired"));
    await expect(adapter.getWalletAddress()).rejects.toMatchObject({ kind: "tokenExpired" });
    await expect(adapter.getWalletAddress()).rejects.toMatchObject({ kind: "tokenExpired" });
    expect(onSessionExpired).toHaveBeenCalledTimes(1);
    expect(instance.currentSessionState()).toBe("expired");
  });

  it("re-arms the hook after updateSessionToken installs a fresh token", async () => {
    const onSessionExpired = vi.fn();
    const dead = mockPortal();
    dead.portal.getEip155Address.mockRejectedValue(new PortalAuthError("expired"));
    const built = provider({ onSessionExpired }, [dead.portal, mockPortal().portal, dead.portal]);
    const adapter = await built.provider.create(context());
    await expect(adapter.getWalletAddress()).rejects.toMatchObject({ kind: "tokenExpired" });

    await built.provider.updateSessionToken("cst-2");
    expect(built.provider.currentSessionState()).toBe("active");
    await expect(adapter.getWalletAddress()).resolves.toBe(EVM);
    expect(onSessionExpired).toHaveBeenCalledTimes(1);
  });

  it("rejects an empty or uninstallable token with InvalidConfig and keeps the current state", async () => {
    const built = provider({}, [mockPortal().portal]);
    const adapter = await built.provider.create(context());
    await adapter.getWalletAddress();
    await expect(built.provider.updateSessionToken("  ")).rejects.toMatchObject({ kind: "invalidConfig" });
    built.createClient.mockRejectedValueOnce(new Error("frame failed"));
    await expect(built.provider.updateSessionToken("cst-2")).rejects.toMatchObject({ kind: "invalidConfig" });
    expect(built.provider.currentSessionState()).toBe("active");
    expect(built.built.map((options) => options.authToken)).toEqual(["cst-1"]);
  });

  it("retries transient read failures with backoff but never retries a send", async () => {
    const { adapter, portal } = await wallet((method) => {
      if (method === "eth_sendTransaction") throw new Error("503 Service Unavailable");
      return defaultRpc(method);
    });
    portal.getEip155Address.mockRejectedValueOnce(new Error("503 Service Unavailable"));
    await expect(adapter.getWalletAddress()).resolves.toBe(EVM);
    expect(portal.getEip155Address).toHaveBeenCalledTimes(2);

    await expect(adapter.sendTransaction(tx)).rejects.toMatchObject({ kind: "providerError" });
    expect(portal.request.mock.calls.filter(([r]) => r.method === "eth_sendTransaction")).toHaveLength(1);
  });

  it("goes silent after close", async () => {
    const onSessionExpired = vi.fn();
    const { adapter, portal, provider: instance } = await wallet(defaultRpc, { onSessionExpired });
    instance.close();
    portal.getEip155Address.mockRejectedValue(new PortalAuthError("expired"));
    await expect(adapter.getWalletAddress()).rejects.toMatchObject({ kind: "tokenExpired" });
    expect(onSessionExpired).not.toHaveBeenCalled();
  });
});
