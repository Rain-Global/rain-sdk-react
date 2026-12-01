import { RainError, RainSdk, Token, UnsignedSolanaTransfer } from "@rainxyz/core";
import {
  EvmChainReader,
  encodeBase64,
  JsonRpcClient,
  RainSolanaSupport,
  TokenMetadataStore,
} from "@rainxyz/core/adapter";
import { describe, expect, it, vi } from "vitest";
import { type PrivyConfig, PrivyProvider } from "../src/PrivyProvider";

const EVM = "0x1111111111111111111111111111111111111111";
const RECIPIENT = "0x2222222222222222222222222222222222222222";
const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F";
const SOL = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const TX_HASH = `0x${"ab".repeat(32)}`;
const CUSTOM_CHAIN = 777;
const ENDPOINTS = {
  84532: "https://base-sepolia.test",
  [CUSTOM_CHAIN]: "https://custom.test",
  901: "https://solana-devnet.test",
};
const word = (n: bigint | number) => BigInt(n).toString(16).padStart(64, "0");

function rpcFetch(handler: (method: string, params: unknown[]) => unknown) {
  const calls: { method: string; params: unknown[] }[] = [];
  const fetchFn = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    const reply = (req: { id: number; method: string; params: unknown[] }) => {
      calls.push({ method: req.method, params: req.params });
      try {
        return { jsonrpc: "2.0", id: req.id, result: handler(req.method, req.params) };
      } catch (error) {
        return { jsonrpc: "2.0", id: req.id, error: { code: 3, message: (error as Error).message } };
      }
    };
    const payload = Array.isArray(body) ? body.map(reply) : reply(body);
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  return { fetchFn: fetchFn as unknown as typeof fetch, calls };
}

function mockWallets() {
  const events: string[] = [];
  const provider = {
    request: vi.fn(async ({ method }: { method: string; params?: unknown[] }): Promise<unknown> => {
      events.push(method);
      if (method === "eth_sendTransaction") return TX_HASH;
      if (method === "eth_signTypedData_v4") return "0xsig";
      if (method === "eth_accounts") return [EVM];
      return undefined;
    }),
  };
  const ethereumWallet = {
    address: EVM,
    switchChain: vi.fn(async (chainId: number) => {
      events.push(`switch:${chainId}`);
    }),
    getEthereumProvider: vi.fn(async () => provider),
  };
  const solanaWallet = {
    address: SOL,
    signTransaction: vi.fn(async ({ transaction }: { transaction: Uint8Array; chain?: string }) => ({
      signedTransaction: new Uint8Array([9, ...transaction]),
    })),
  };
  return { ethereumWallet, solanaWallet, provider, events };
}

async function setup(
  rpc: (method: string, params: unknown[]) => unknown = () => "0x",
  config: Partial<PrivyConfig> = {},
) {
  const wallets = mockWallets();
  const { fetchFn, calls } = rpcFetch(rpc);
  const jsonRpc = new JsonRpcClient({ fetchFn });
  const reader = new EvmChainReader(ENDPOINTS, jsonRpc);
  const instance = new PrivyProvider(
    { ethereumWallet: wallets.ethereumWallet, solanaWallet: wallets.solanaWallet, ...config },
    { sleep: async () => undefined },
  );
  const adapter = await instance.create({
    rpcEndpoints: ENDPOINTS,
    tokenStore: new TokenMetadataStore(reader, [
      { chainId: CUSTOM_CHAIN, address: USDC, symbol: "USDC", decimals: 6, name: "USD Coin" },
      { chainId: CUSTOM_CHAIN, address: DAI, symbol: "DAI", decimals: 18, name: "Dai" },
    ]),
    evmChainReader: reader,
    jsonRpcClient: jsonRpc,
    solanaSupport: new RainSolanaSupport(ENDPOINTS, jsonRpc),
  });
  return { ...wallets, adapter, calls, provider: instance, walletProvider: wallets.provider };
}

const tx = { chainId: 84532, from: EVM, to: RECIPIENT, data: "0x", value: "0x1" };
const sessionError = Object.assign(new Error("not logged in"), {
  code: "attempted_rpc_call_before_logged_in",
});

describe("PrivyProvider", () => {
  it("registers under the privy id with export, recovery and multiChain", async () => {
    const { ethereumWallet } = mockWallets();
    const rain = await RainSdk.builder()
      .rpcEndpoints(ENDPOINTS)
      .register(new PrivyProvider({ ethereumWallet }))
      .build();
    const client = await rain.provider("privy");
    expect(client.providerId).toBe("privy");
    await expect(client.getWalletAddress()).resolves.toBe(EVM);
    expect(new PrivyProvider({ ethereumWallet }).capabilities).toEqual(
      new Set(["export", "recovery", "multiChain"]),
    );
  });

  it("requires an Ethereum wallet", () => {
    expect(() => new PrivyProvider({} as PrivyConfig)).toThrow(RainError.InvalidConfig);
  });

  it("resolves addresses per family and honors the EVM override", async () => {
    const { adapter } = await setup(undefined, { walletAddress: RECIPIENT });
    await expect(adapter.getWalletAddress(84532)).resolves.toBe(RECIPIENT);
    await expect(adapter.getWalletAddress(901)).resolves.toBe(SOL);
  });

  it("reports WalletUnavailable on Solana without a Solana wallet", async () => {
    const { adapter } = await setup(undefined, { solanaWallet: undefined });
    await expect(adapter.getWalletAddress(901)).rejects.toMatchObject({ kind: "walletUnavailable" });
  });

  it("maps Privy client errors through RainError.from", () => {
    new PrivyProvider({ ethereumWallet: mockWallets().ethereumWallet });
    expect(RainError.from(sessionError).kind).toBe("tokenExpired");
    expect(RainError.from({ code: "invalid_auth", status: 401 }).kind).toBe("tokenExpired");
    expect(RainError.from({ privyErrorCode: "exited_auth_flow" }).kind).toBe("userRejected");
    expect(RainError.from({ code: "embedded_wallet_needs_recovery" }).kind).toBe("walletUnavailable");
    expect(RainError.from({ code: "chain_not_supported" }).kind).toBe("internalError");
    expect(RainError.from({ status: 401 }).kind).toBe("providerError");
  });
});

describe("EVM", () => {
  it("simulates on Rain's RPC, switches chain and sends through the embedded wallet", async () => {
    const { adapter, calls, events, walletProvider, provider } = await setup();
    await expect(adapter.sendNativeToken(84532, RECIPIENT, "0.5")).resolves.toBe(TX_HASH);
    expect(calls[0]).toEqual({
      method: "eth_call",
      params: [{ from: EVM, to: RECIPIENT, value: "0x6f05b59d3b20000" }, "latest"],
    });
    expect(events).toEqual(["switch:84532", "eth_sendTransaction"]);
    expect(walletProvider.request).toHaveBeenCalledWith({
      method: "eth_sendTransaction",
      params: [{ from: EVM, to: RECIPIENT, value: "0x6f05b59d3b20000" }],
    });
    expect(provider.currentSessionState()).toBe("active");
  });

  it("fails a reverting send as TransactionSimulationFailed before Privy sees it", async () => {
    const { adapter, events } = await setup(() => {
      throw new Error("execution reverted");
    });
    await expect(adapter.sendTransaction(tx)).rejects.toMatchObject({ kind: "transactionSimulationFailed" });
    expect(events).toEqual([]);
  });

  it("runs each switch-and-send pair alone", async () => {
    const { adapter, events, walletProvider } = await setup();
    let release: () => void = () => undefined;
    walletProvider.request.mockImplementationOnce(async ({ method }) => {
      events.push(method);
      await new Promise<void>((resolve) => (release = resolve));
      return TX_HASH;
    });
    const first = adapter.sendTransaction(tx);
    const second = adapter.sendTransaction({ ...tx, chainId: CUSTOM_CHAIN });
    await vi.waitFor(() => expect(events).toEqual(["switch:84532", "eth_sendTransaction"]));
    release();
    await Promise.all([first, second]);
    expect(events).toEqual([
      "switch:84532",
      "eth_sendTransaction",
      `switch:${CUSTOM_CHAIN}`,
      "eth_sendTransaction",
    ]);
  });

  it("encodes an ERC-20 transfer", async () => {
    const { adapter, walletProvider } = await setup();
    await adapter.sendToken({
      chainId: 84532,
      contractAddress: USDC,
      toAddress: RECIPIENT,
      amount: "2",
      decimals: 6,
    });
    expect(walletProvider.request).toHaveBeenCalledWith({
      method: "eth_sendTransaction",
      params: [
        {
          from: EVM,
          to: USDC,
          value: "0x0",
          data: `0xa9059cbb${word(0).slice(0, 24)}${RECIPIENT.slice(2)}${word(2_000_000)}`,
        },
      ],
    });
  });

  it("signs typed data with eth_signTypedData_v4", async () => {
    const { adapter, walletProvider } = await setup();
    await expect(adapter.signTypedData(84532, EVM, "{}")).resolves.toBe("0xsig");
    expect(walletProvider.request).toHaveBeenCalledWith({
      method: "eth_signTypedData_v4",
      params: [EVM, "{}"],
    });
  });

  it("estimates the fee from Rain's RPC", async () => {
    const { adapter } = await setup((method) => (method === "eth_estimateGas" ? "0x5208" : "0x3b9aca00"));
    await expect(adapter.estimateTransactionFee(tx)).resolves.toBe("0.000021");
  });

  it("refuses EVM-only operations on Solana", async () => {
    const { adapter } = await setup();
    await expect(adapter.sendTransaction({ ...tx, chainId: 901 })).rejects.toMatchObject({
      kind: "invalidConfig",
    });
    await expect(adapter.signTypedData(901, SOL, "{}")).rejects.toMatchObject({ kind: "invalidConfig" });
  });

  it("reads the native balance plus non-zero registered tokens from Rain's RPC", async () => {
    const { adapter } = await setup((method, params) => {
      if (method === "eth_getBalance") return "0xde0b6b3a7640000";
      const call = params[0] as { to: string };
      return `0x${word(call.to === USDC ? 2_500_000 : 0)}`;
    });
    const balances = await adapter.getBalances(CUSTOM_CHAIN);
    expect(balances.map((b) => [b.token, b.decimalAmount])).toEqual([
      [Token.native, "1"],
      [Token.contract(USDC), "2.5"],
    ]);
  });

  it("returns no history", async () => {
    const { adapter } = await setup();
    await expect(adapter.getTransactions({ chainId: 84532 })).resolves.toEqual([]);
  });
});

describe("Solana", () => {
  it("signs with the embedded Solana wallet and broadcasts on Rain's RPC", async () => {
    const { adapter, solanaWallet, calls } = await setup((method) =>
      method === "sendTransaction" ? "sig-1" : null,
    );
    const unsigned = new UnsignedSolanaTransfer(new Uint8Array([1, 2, 3]), "blockhash");
    await expect(adapter.sendSolanaTransaction?.(901, unsigned)).resolves.toBe("sig-1");
    expect(solanaWallet.signTransaction).toHaveBeenCalledWith({
      transaction: new Uint8Array([1, 2, 3]),
      chain: "solana:devnet",
    });
    expect(calls[0]).toEqual({
      method: "sendTransaction",
      params: [
        encodeBase64(new Uint8Array([9, 1, 2, 3])),
        { encoding: "base64", preflightCommitment: "confirmed" },
      ],
    });
  });
});

describe("session", () => {
  it("treats a Privy auth failure as terminal: TokenExpired, one hook, then fail fast", async () => {
    const onSessionExpired = vi.fn();
    const { adapter, walletProvider, provider } = await setup(undefined, { onSessionExpired });
    walletProvider.request.mockRejectedValueOnce(sessionError);
    await expect(adapter.signTypedData(84532, EVM, "{}")).rejects.toMatchObject({ kind: "tokenExpired" });
    await expect(adapter.signTypedData(84532, EVM, "{}")).rejects.toMatchObject({ kind: "tokenExpired" });
    expect(walletProvider.request).toHaveBeenCalledTimes(1);
    expect(onSessionExpired).toHaveBeenCalledTimes(1);
    expect(provider.currentSessionState()).toBe("unauthenticated");
  });

  it("maps a user cancellation to UserRejected without ending the session", async () => {
    const { adapter, walletProvider, provider } = await setup();
    walletProvider.request.mockRejectedValueOnce(Object.assign(new Error("User rejected"), { code: 4001 }));
    await expect(adapter.signTypedData(84532, EVM, "{}")).rejects.toMatchObject({ kind: "userRejected" });
    expect(provider.currentSessionState()).toBe("loading");
  });

  it("checks the session on refreshSession, retrying a transient failure", async () => {
    const { walletProvider, provider } = await setup();
    walletProvider.request.mockRejectedValueOnce({ code: "client_request_timeout" });
    await expect(provider.refreshSession()).resolves.toBeUndefined();
    expect(provider.currentSessionState()).toBe("active");
    walletProvider.request.mockRejectedValueOnce(sessionError);
    await expect(provider.refreshSession()).rejects.toMatchObject({ kind: "tokenExpired" });
  });

  it("goes silent after close", async () => {
    const onSessionExpired = vi.fn();
    const { adapter, walletProvider, provider } = await setup(undefined, { onSessionExpired });
    provider.close();
    walletProvider.request.mockRejectedValueOnce(sessionError);
    await expect(adapter.signTypedData(84532, EVM, "{}")).rejects.toMatchObject({ kind: "tokenExpired" });
    expect(onSessionExpired).not.toHaveBeenCalled();
  });
});
