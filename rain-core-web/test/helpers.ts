import { vi } from "vitest";
import type { WalletProvider } from "../src/provider/WalletProvider";
import type { ChainReader, MinedReceipt } from "../src/services/chain-reader/EvmChainReader";

export const WALLET = "0x1111111111111111111111111111111111111111";
export const BASE_SEPOLIA_USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
export const APPROVAL_SPENDER = "0x5a6E6b0d5Ea051CfFF9b3dcC2Aa8Dac226458f29";

export function mockWallet(overrides: Partial<WalletProvider> = {}): WalletProvider {
  return {
    getWalletAddress: vi.fn(async () => WALLET),
    sendNativeToken: vi.fn(async () => "0xnative"),
    sendToken: vi.fn(async () => "0xtoken"),
    getBalance: vi.fn(async () => {
      throw new Error("not mocked");
    }),
    getBalances: vi.fn(async () => []),
    getTransactions: vi.fn(async () => []),
    signTypedData: vi.fn(async () => `0x${"bb".repeat(65)}`),
    sendTransaction: vi.fn(async () => "0xhash"),
    estimateTransactionFee: vi.fn(async () => "0.0001"),
    ...overrides,
  };
}

export class MockChainReader implements ChainReader {
  ethCallResults = new Map<string, string | Error>();
  receipts: (MinedReceipt | null | Error)[] = [];
  allowances: (bigint | Error)[] = [];
  decimals = new Map<string, number | Error>();
  ethCalls: { to: string; data: string; block?: string | undefined }[] = [];
  allowanceReads: (string | undefined)[] = [];

  async getNativeBalance(): Promise<bigint> {
    return 0n;
  }
  async getErc20Balance(): Promise<bigint> {
    return 0n;
  }
  async getBalances(): Promise<never[]> {
    return [];
  }
  async getBalance(): Promise<never> {
    throw new Error("not mocked");
  }
  async getDecimals(_chainId: number, tokenAddress: string): Promise<number> {
    const value = this.decimals.get(tokenAddress.toLowerCase());
    if (value === undefined || value instanceof Error) throw value ?? new Error("no decimals");
    return value;
  }
  async getSymbol(): Promise<string | undefined> {
    return "TKN";
  }
  async getName(): Promise<string | undefined> {
    return "Token";
  }
  async getErc20Allowance(
    _chainId: number,
    _token: string,
    _owner: string,
    _spender: string,
    atBlock?: string,
  ): Promise<bigint> {
    this.allowanceReads.push(atBlock);
    const next = this.allowances.length > 1 ? this.allowances.shift() : this.allowances[0];
    if (next === undefined) throw new Error("no allowance mocked");
    if (next instanceof Error) throw next;
    return next;
  }
  async getTransactionReceipt(): Promise<MinedReceipt | null> {
    const next = this.receipts.length > 1 ? this.receipts.shift() : this.receipts[0];
    if (next instanceof Error) throw next;
    return next ?? null;
  }
  async ethCall(_chainId: number, to: string, data: string, block?: string): Promise<string> {
    this.ethCalls.push({ to, data, block });
    const selector = data.slice(0, 10);
    const result = this.ethCallResults.get(selector);
    if (result === undefined) throw new Error(`no eth_call mocked for ${selector}`);
    if (result instanceof Error) throw result;
    return result;
  }
}

/** A `fetch` that answers JSON-RPC requests from `handler`, recording each request body. */
export function rpcFetch(handler: (method: string, params: unknown[]) => unknown) {
  const calls: { method: string; params: unknown[] }[] = [];
  const fetchFn = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    const reply = (req: { id: number; method: string; params: unknown[] }) => {
      calls.push({ method: req.method, params: req.params });
      try {
        return { jsonrpc: "2.0", id: req.id, result: handler(req.method, req.params) };
      } catch (error) {
        const e = error as { code?: number; message: string; data?: unknown };
        return {
          jsonrpc: "2.0",
          id: req.id,
          error: { code: e.code ?? -32000, message: e.message, data: e.data },
        };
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

export function word(value: bigint | number): string {
  return BigInt(value).toString(16).padStart(64, "0");
}
