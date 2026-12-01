import type { SessionPolicy } from "@rainxyz/core";
import {
  EvmChainReader,
  JsonRpcClient,
  RainSolanaSupport,
  SessionCoordinator,
  TokenMetadataStore,
} from "@rainxyz/core/adapter";
import type { TurnkeyClient } from "@turnkey/core";
import { vi } from "vitest";
import { type TurnkeySessionInfo, turnkeySessionBackend } from "../src/TurnkeyClientLike";
import { TurnkeyWalletProviderAdapter } from "../src/TurnkeyWalletProviderAdapter";

export const EVM = "0x1111111111111111111111111111111111111111";
export const SOL = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
export const RECIPIENT = "0x2222222222222222222222222222222222222222";
export const ENDPOINTS = {
  84532: "https://base-sepolia.test",
  43114: "https://avalanche.test",
  901: "https://solana-devnet.test",
};

export function rpcFetch(handler: (method: string, params: unknown[]) => unknown) {
  const calls: { method: string; params: unknown[] }[] = [];
  const fetchFn = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    const reply = (req: { id: number; method: string; params: unknown[] }) => {
      calls.push({ method: req.method, params: req.params });
      try {
        return { jsonrpc: "2.0", id: req.id, result: handler(req.method, req.params) };
      } catch (error) {
        return { jsonrpc: "2.0", id: req.id, error: { code: -32000, message: (error as Error).message } };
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

export function mockTurnkeyClient(expiresIn = 3600) {
  const session = {
    sessionType: "SESSION_TYPE_READ_WRITE",
    organizationId: "org-1",
    userId: "user-1",
    expiry: Math.floor(Date.now() / 1000) + expiresIn,
    token: "jwt",
  };
  const client = {
    session: session as typeof session | undefined,
    getSession: vi.fn(async () => client.session),
    refreshSession: vi.fn(async () => undefined),
    fetchWallets: vi.fn(async () => [
      {
        walletId: "wallet-1",
        source: "embedded",
        accounts: [
          { addressFormat: "ADDRESS_FORMAT_ETHEREUM", address: EVM },
          { addressFormat: "ADDRESS_FORMAT_SOLANA", address: SOL },
        ],
      },
    ]),
    ethSendTransaction: vi.fn(async (_params: unknown) => "status-evm"),
    solSendTransaction: vi.fn(async (_params: unknown) => "status-sol"),
    exportWallet: vi.fn(async (_params: unknown) => "wallet-bundle"),
    exportWalletAccount: vi.fn(async (_params: unknown) => "account-bundle"),
    httpClient: {
      getNonces: vi.fn(async (_body: unknown) => ({ gasStationNonce: "42" })),
      getSendTransactionStatus: vi.fn(
        async (_body: unknown): Promise<Record<string, unknown>> => ({
          txStatus: "COMPLETED",
          eth: { txHash: "0xmined" },
        }),
      ),
      getWalletAddressBalances: vi.fn(
        async (_body: unknown): Promise<Record<string, unknown>> => ({ balances: [] }),
      ),
      getActivities: vi.fn(async (_body: unknown): Promise<Record<string, unknown>> => ({ activities: [] })),
      listEthTransactionHistory: vi.fn(
        async (_body: unknown): Promise<Record<string, unknown>> => ({ transactions: [] }),
      ),
      listSolTransactionHistory: vi.fn(
        async (_body: unknown): Promise<Record<string, unknown>> => ({ transactions: [] }),
      ),
      signRawPayload: vi.fn(async (_body: unknown) => ({ r: "0x01", s: "0x02", v: "00" })),
    },
  };
  return client;
}

export type MockTurnkeyClient = ReturnType<typeof mockTurnkeyClient>;

export function asClient(mock: MockTurnkeyClient): TurnkeyClient {
  return mock as unknown as TurnkeyClient;
}

export function buildAdapter(
  mock: MockTurnkeyClient,
  options: {
    sponsorGas?: boolean;
    rpc?: (method: string, params: unknown[]) => unknown;
    policy?: SessionPolicy;
    onSessionExpired?: () => void;
  } = {},
) {
  const { fetchFn, calls } = rpcFetch(options.rpc ?? (() => "0x0"));
  const jsonRpc = new JsonRpcClient({ fetchFn });
  const chainReader = new EvmChainReader(ENDPOINTS, jsonRpc);
  const sessions = new SessionCoordinator<TurnkeySessionInfo>(
    turnkeySessionBackend(asClient(mock)),
    options.policy,
    { sleep: async () => {}, onSessionExpired: options.onSessionExpired },
  );
  const adapter = new TurnkeyWalletProviderAdapter({
    client: asClient(mock),
    sessions,
    rpcEndpoints: ENDPOINTS,
    jsonRpc,
    chainReader,
    solana: new RainSolanaSupport(ENDPOINTS, jsonRpc),
    tokenStore: new TokenMetadataStore(chainReader),
    sponsorGas: options.sponsorGas ?? false,
    pollIntervalMs: 0,
  });
  return { adapter, calls, sessions };
}
