import {
  Capability,
  isRainError,
  RainError,
  RainSdk,
  SessionPolicy,
  Token,
  UnsignedSolanaTransfer,
} from "@rainxyz/core";
import { JsonRpcClient, SessionCoordinator } from "@rainxyz/core/adapter";
import { TurnkeyActivityError, TurnkeyError, TurnkeyNetworkError, TurnkeyRequestError } from "@turnkey/core";
import { describe, expect, it, vi } from "vitest";
import { TurnkeyBroadcastChains } from "../src/TurnkeyBroadcastChains";
import { turnkeySessionBackend } from "../src/TurnkeyClientLike";
import { mapTurnkeyError } from "../src/TurnkeyErrorMapping";
import { TurnkeyExporter } from "../src/TurnkeyExport";
import { TurnkeyProvider } from "../src/TurnkeyProvider";
import { sendFailure } from "../src/TurnkeyWalletProviderAdapter";
import {
  asClient,
  buildAdapter,
  ENDPOINTS,
  EVM,
  mockTurnkeyClient,
  RECIPIENT,
  rpcFetch,
  SOL,
} from "./helpers";

const kindOf = (error: unknown) => (isRainError(error) ? error.kind : String(error));

describe("TurnkeyBroadcastChains", () => {
  it("covers the native list and fails closed elsewhere with RAIN_104", () => {
    for (const chainId of [1, 8453, 84532, 42161, 421614, 10, 56, 137, 143, 4217, 4663, 900, 901]) {
      expect(TurnkeyBroadcastChains.supportsSend(chainId)).toBe(true);
    }
    for (const chainId of [43114, 42220, 324, 902, 5042]) {
      expect(TurnkeyBroadcastChains.supportsSend(chainId)).toBe(false);
    }
    expect(() => TurnkeyBroadcastChains.requireSendSupport(43114)).toThrow(
      expect.objectContaining({ code: "RAIN_104", chainId: 43114 }),
    );
  });
});

describe("Turnkey addresses", () => {
  it("resolves each family once per session, single-flighted, and re-resolves after a user switch", async () => {
    const mock = mockTurnkeyClient();
    const { adapter } = buildAdapter(mock);
    const [a, b] = await Promise.all([adapter.getWalletAddress(), adapter.getWalletAddress(84532)]);
    expect([a, b]).toEqual([EVM, EVM]);
    expect(await adapter.getWalletAddress(901)).toBe(SOL);
    expect(mock.fetchWallets).toHaveBeenCalledTimes(2);

    mock.session = { ...mock.session!, organizationId: "org-2" };
    await adapter.getWalletAddress();
    expect(mock.fetchWallets).toHaveBeenCalledTimes(3);
  });

  it("is WalletUnavailable when the session has no account for the family, TokenExpired with no session", async () => {
    const mock = mockTurnkeyClient();
    mock.fetchWallets.mockResolvedValue([
      {
        walletId: "w",
        source: "embedded",
        accounts: [{ addressFormat: "ADDRESS_FORMAT_ETHEREUM", address: EVM }],
      },
    ]);
    const { adapter } = buildAdapter(mock);
    await expect(adapter.getWalletAddress(901)).rejects.toMatchObject({ code: "RAIN_404" });
    mock.session = undefined;
    await expect(buildAdapter(mock).adapter.getWalletAddress()).rejects.toMatchObject({ code: "RAIN_201" });
  });
});

describe("Turnkey EVM sends", () => {
  const rpc = (estimate: string) => (method: string) =>
    ({ eth_getTransactionCount: "0x5", eth_estimateGas: estimate, eth_gasPrice: "0x3b9aca00" })[method];

  it("self-paid: pins nonce, buffered gas and fees from the node, and returns the mined hash", async () => {
    const mock = mockTurnkeyClient();
    const { adapter } = buildAdapter(mock, { rpc: rpc("0x5208") });
    const hash = await adapter.sendTransaction({
      chainId: 84532,
      from: EVM,
      to: RECIPIENT,
      data: "",
      value: "0xde0b6b3a7640000",
    });
    expect(hash).toBe("0xmined");
    expect(mock.ethSendTransaction).toHaveBeenCalledWith({
      organizationId: "org-1",
      transaction: {
        from: EVM,
        to: RECIPIENT,
        caip2: "eip155:84532",
        value: "1000000000000000000",
        data: "0x",
        nonce: "5",
        gasLimit: "25200",
        maxFeePerGas: "1000000000",
        maxPriorityFeePerGas: "1000000000",
        sponsor: false,
      },
    });
    expect(mock.httpClient.getNonces).not.toHaveBeenCalled();
  });

  it("refuses a contract call when the node gives no gas estimate", async () => {
    const { adapter } = buildAdapter(mockTurnkeyClient(), { rpc: rpc("0x0") });
    await expect(
      adapter.sendTransaction({ chainId: 84532, from: EVM, to: RECIPIENT, data: "0xabcdef", value: "0x0" }),
    ).rejects.toMatchObject({ code: "RAIN_502" });
  });

  it("sponsored: minimal payload with the gas-station nonce and no node calls", async () => {
    const mock = mockTurnkeyClient();
    const { adapter, calls } = buildAdapter(mock, { sponsorGas: true });
    await adapter.sendToken({
      chainId: 84532,
      contractAddress: RECIPIENT,
      toAddress: EVM,
      amount: "1.5",
      decimals: 6,
    });
    expect(mock.ethSendTransaction.mock.calls[0]?.[0]).toHaveProperty("transaction", {
      from: EVM,
      to: RECIPIENT,
      caip2: "eip155:84532",
      value: "0",
      data: expect.stringMatching(/^0xa9059cbb/),
      sponsor: true,
      gasStationNonce: "42",
    });
    expect(mock.httpClient.getNonces).toHaveBeenCalledWith(
      expect.objectContaining({ address: EVM, caip2: "eip155:84532", gasStationNonce: true }),
    );
    expect(calls).toEqual([]);
    expect(adapter.sponsorsFees(84532)).toBe(true);
    expect(adapter.sponsorsFees(43114)).toBe(false);
  });

  it("fails closed on a chain Turnkey cannot broadcast on before any vendor call", async () => {
    const mock = mockTurnkeyClient();
    const { adapter } = buildAdapter(mock);
    await expect(adapter.sendNativeToken(43114, RECIPIENT, "1")).rejects.toMatchObject({ code: "RAIN_104" });
    expect(mock.fetchWallets).not.toHaveBeenCalled();
    expect(mock.ethSendTransaction).not.toHaveBeenCalled();
  });

  it("maps send statuses: decoded revert, plain failure, timeout and a session dying mid-poll", async () => {
    const send = { chainId: 84532, from: EVM, to: RECIPIENT, data: "0x", value: "0x1" };
    const mock = mockTurnkeyClient();
    const { adapter } = buildAdapter(mock, { sponsorGas: true });

    mock.httpClient.getSendTransactionStatus.mockResolvedValueOnce({
      txStatus: "FAILED",
      error: { message: "reverted", eth: { revertChain: [{ address: RECIPIENT }] } },
    });
    expect(kindOf(await adapter.sendTransaction(send).catch((e) => e))).toBe("transactionSimulationFailed");

    mock.httpClient.getSendTransactionStatus.mockResolvedValueOnce({ txStatus: "FAILED", txError: "nope" });
    expect(kindOf(await adapter.sendTransaction(send).catch((e) => e))).toBe("providerError");

    mock.httpClient.getSendTransactionStatus.mockResolvedValue({ txStatus: "PENDING" });
    const pending = await adapter.sendTransaction(send).catch((e) => e);
    expect(pending).toBeInstanceOf(RainError.TransactionPending);
    expect((pending as RainError.TransactionPending).statusId).toBe("status-evm");

    mock.httpClient.getSendTransactionStatus.mockRejectedValue(
      new TurnkeyRequestError({ code: 3, message: "x", details: null }),
    );
    expect(kindOf(await adapter.sendTransaction(send).catch((e) => e))).toBe("transactionPending");

    mock.httpClient.getSendTransactionStatus.mockRejectedValue(
      new TurnkeyRequestError({ code: 16, message: "x", details: null }),
    );
    mock.refreshSession.mockRejectedValue(new Error("refresh failed"));
    const died = await adapter.sendTransaction(send).catch((e) => e);
    expect(kindOf(died)).toBe("transactionPending");
  });

  it("sorts a failed send call: a refusal stays itself, a pending activity is RAIN_302, the rest RAIN_305", async () => {
    const send = { chainId: 84532, from: EVM, to: RECIPIENT, data: "0x", value: "0x1" };
    const mock = mockTurnkeyClient();
    const { adapter } = buildAdapter(mock, { sponsorGas: true });
    const wrapped = (cause: unknown) =>
      new TurnkeyError(
        "Failed to sign and send Ethereum transaction",
        "ETH_SEND_TRANSACTION_ERROR" as never,
        cause,
      );
    const grpc = (code: number) => new TurnkeyRequestError({ code, message: "x", details: null });
    const activity = (activityStatus: string) =>
      new TurnkeyActivityError({
        message: "not completed",
        activityId: "activity-1",
        activityStatus: activityStatus as never,
        activityType: "ACTIVITY_TYPE_ETH_SEND_TRANSACTION" as never,
      });
    const failWith = (error: unknown) => {
      mock.ethSendTransaction.mockRejectedValueOnce(error);
      return adapter.sendTransaction(send).catch((e: unknown) => e);
    };

    expect(kindOf(await failWith(wrapped(grpc(3))))).toBe("providerError");
    expect(kindOf(await failWith(wrapped(grpc(9))))).toBe("providerError");
    expect(kindOf(await failWith(activity("ACTIVITY_STATUS_FAILED")))).toBe("providerError");
    expect(await failWith(activity("ACTIVITY_STATUS_PENDING"))).toMatchObject({
      code: "RAIN_302",
      statusId: "activity-1",
    });

    const unknown = [
      wrapped(grpc(16)),
      wrapped(grpc(13)),
      wrapped(new TypeError("Failed to fetch")),
      new Error("502 Bad Gateway"),
    ];
    for (const error of unknown) {
      const outcome = (await failWith(error)) as RainError;
      expect(outcome.code).toBe("RAIN_305");
      expect(outcome.cause).toBeUndefined();
    }
    expect(mock.ethSendTransaction).toHaveBeenCalledTimes(8);
    expect(mock.refreshSession).toHaveBeenCalledOnce();
  });

  it("sendFailure treats Solana failure details as a revert", () => {
    expect(
      kindOf(
        sendFailure({ txStatus: "FAILED", error: { solana: { logs: ["Program failed"] } } } as never, "x"),
      ),
    ).toBe("transactionSimulationFailed");
    expect(sendFailure({ txStatus: "INCLUDED" } as never, "x")).toBeUndefined();
  });

  it("signs typed data through signRawPayload with EIP-712 encoding and a normalized v", async () => {
    const mock = mockTurnkeyClient();
    const { adapter } = buildAdapter(mock);
    const signature = await adapter.signTypedData(84532, EVM, "{}");
    expect(signature).toBe(`0x${"0".repeat(63)}1${"0".repeat(63)}21b`);
    expect(mock.httpClient.signRawPayload).toHaveBeenCalledWith({
      organizationId: "org-1",
      signWith: EVM,
      payload: "{}",
      encoding: "PAYLOAD_ENCODING_EIP712",
      hashFunction: "HASH_FUNCTION_NO_OP",
    });
    await expect(adapter.signTypedData(901, SOL, "{}")).rejects.toMatchObject({ code: "RAIN_102" });
  });

  it("estimates the real chain cost even when sponsored", async () => {
    const { adapter } = buildAdapter(mockTurnkeyClient(), { sponsorGas: true, rpc: rpc("0x5208") });
    await expect(
      adapter.estimateTransactionFee({ chainId: 84532, from: EVM, to: RECIPIENT, data: "0x", value: "0x0" }),
    ).resolves.toBe("0.000021");
  });
});

describe("Turnkey Solana sends", () => {
  const unsigned = new UnsignedSolanaTransfer(
    new Uint8Array([1, 2, 3]),
    "Blockhash1111111111111111111111111111111111",
  );

  it("submits sponsored hex bytes and returns the signature from the status", async () => {
    const mock = mockTurnkeyClient();
    mock.httpClient.getSendTransactionStatus.mockResolvedValue({
      txStatus: "INCLUDED",
      solana: { signature: "sig-1" },
    });
    const { adapter } = buildAdapter(mock, { sponsorGas: true, rpc: () => [] });
    await expect(adapter.sendSolanaTransaction(901, unsigned)).resolves.toBe("sig-1");
    expect(mock.solSendTransaction).toHaveBeenCalledWith({
      organizationId: "org-1",
      transaction: {
        caip2: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
        recentBlockhash: unsigned.recentBlockhash,
        signWith: SOL,
        sponsor: true,
        unsignedTransaction: "010203",
      },
    });
  });

  it("recovers a signature newer than the pre-send baseline from the node, else returns the status id", async () => {
    const mock = mockTurnkeyClient();
    mock.httpClient.getSendTransactionStatus.mockResolvedValue({ txStatus: "INCLUDED" });
    let reads = 0;
    const { adapter } = buildAdapter(mock, {
      rpc: () => {
        reads += 1;
        return [{ signature: reads === 1 ? "old" : "new" }];
      },
    });
    await expect(adapter.sendSolanaTransaction(901, unsigned)).resolves.toBe("new");

    const stuck = buildAdapter(mock, { rpc: () => [{ signature: "old" }] });
    await expect(stuck.adapter.sendSolanaTransaction(901, unsigned)).resolves.toBe("status-sol");

    mock.httpClient.getSendTransactionStatus.mockRejectedValue(
      new TurnkeyRequestError({ code: 3, message: "x", details: null }),
    );
    await expect(stuck.adapter.sendSolanaTransaction(901, unsigned)).resolves.toBe("status-sol");
  });

  it("a rejected session on a send is RAIN_305, runs once, and refreshes or reports the session", async () => {
    const grpc = (code: number) => new TurnkeyRequestError({ code, message: "x", details: null });
    const run = async (error: unknown, refreshFails = false, policy?: SessionPolicy) => {
      const mock = mockTurnkeyClient();
      const onSessionExpired = vi.fn();
      mock.solSendTransaction.mockRejectedValueOnce(error);
      if (refreshFails) mock.refreshSession.mockRejectedValue(grpc(16));
      const { adapter } = buildAdapter(mock, { rpc: () => [], policy, onSessionExpired });
      await expect(adapter.sendSolanaTransaction(901, unsigned)).rejects.toMatchObject({ code: "RAIN_305" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      return [
        mock.solSendTransaction.mock.calls.length,
        mock.refreshSession.mock.calls.length,
        onSessionExpired.mock.calls.length,
      ];
    };
    const expiredKey = new TurnkeyError("Session API key has expired", "SESSION_EXPIRED" as never, grpc(7));

    expect(await run(grpc(16))).toEqual([1, 1, 0]);
    expect(await run(grpc(16), true)).toEqual([1, 1, 1]);
    expect(await run(grpc(16), false, SessionPolicy.create({ autoRefresh: false }))).toEqual([1, 0, 1]);
    expect(await run(expiredKey)).toEqual([1, 1, 0]);
  });

  it("refuses Solana testnet, which Turnkey does not broadcast on", async () => {
    const { adapter } = buildAdapter(mockTurnkeyClient());
    await expect(adapter.sendSolanaTransaction(902, unsigned)).rejects.toMatchObject({ code: "RAIN_104" });
  });
});

describe("Turnkey balances", () => {
  it("reads covered chains from Turnkey, dropping zero tokens but keeping native", async () => {
    const mock = mockTurnkeyClient();
    mock.httpClient.getWalletAddressBalances.mockResolvedValue({
      balances: [
        { caip19: "eip155:84532/slip44:60", balance: "2000000000000000000", decimals: 18 },
        { caip19: `eip155:84532/erc20:${RECIPIENT}`, balance: "1500000", decimals: 6, symbol: "USDC" },
        {
          caip19: "eip155:84532/erc20:0x3333333333333333333333333333333333333333",
          balance: "0",
          decimals: 6,
        },
      ],
    });
    const { adapter } = buildAdapter(mock);
    const balances = await adapter.getBalances(84532);
    expect(balances.map((b) => [b.token.type, b.formatted, b.symbol])).toEqual([
      ["native", "2", "ETH"],
      ["contract", "1.5", "USDC"],
    ]);
  });

  it("reads uncovered chains from the node", async () => {
    const mock = mockTurnkeyClient();
    const { adapter, calls } = buildAdapter(mock, { rpc: () => "0xde0b6b3a7640000" });
    const balance = await adapter.getBalance(43114, Token.native);
    expect(balance.formatted).toBe("1");
    expect(calls[0]?.method).toBe("eth_getBalance");
    expect(mock.httpClient.getWalletAddressBalances).not.toHaveBeenCalled();
  });

  it("falls back to the node for Solana but never masks a dead session", async () => {
    const mock = mockTurnkeyClient();
    mock.httpClient.getWalletAddressBalances.mockRejectedValue(new Error("not indexed"));
    const { adapter } = buildAdapter(mock, {
      rpc: (method) => (method === "getBalance" ? { value: 1_500_000_000 } : null),
    });
    await expect(adapter.getBalance(901, Token.native)).resolves.toMatchObject({ formatted: "1.5" });

    mock.httpClient.getWalletAddressBalances.mockRejectedValue(
      new TurnkeyRequestError({ code: 16, message: "x", details: null }),
    );
    mock.refreshSession.mockRejectedValue(new Error("refresh failed"));
    await expect(adapter.getBalance(901, Token.native)).rejects.toMatchObject({ code: "RAIN_201" });
  });
});

describe("Turnkey history", () => {
  it("maps indexed rows, newest first, with direction relative to the wallet", async () => {
    const mock = mockTurnkeyClient();
    mock.httpClient.listEthTransactionHistory.mockResolvedValue({
      transactions: [
        {
          transactionHash: "0xold",
          block: { number: "1", timestamp: "2026-01-01T00:00:00Z" },
          status: "SUCCESS",
          from: RECIPIENT,
          transfers: [
            {
              direction: "IN",
              amount: "2500000",
              counterparty: RECIPIENT,
              asset: { caip19: `eip155:84532/erc20:${RECIPIENT}`, symbol: "USDC", decimals: 6 },
            },
          ],
        },
        {
          transactionHash: "0xnew",
          block: { number: "2", timestamp: "2026-02-01T00:00:00.123Z" },
          status: "EXECUTION_REVERTED",
          from: "0xsponsor",
          transfers: [
            {
              direction: "OUT",
              amount: "1",
              counterparty: "",
              asset: { caip19: "eip155:84532/slip44:60", decimals: 18 },
            },
          ],
          turnkey: { sponsored: true },
        },
      ],
    });
    const { adapter } = buildAdapter(mock);
    const [newest, oldest] = await adapter.getTransactions({ chainId: 84532, limit: 5 });
    expect(newest).toMatchObject({
      hash: "0xnew",
      from: EVM,
      timestamp: "2026-02-01T00:00:00Z",
      category: "external",
      metadata: { status: "executionReverted", sponsored: true, type: "transferSent" },
    });
    expect(oldest).toMatchObject({
      hash: "0xold",
      from: RECIPIENT,
      to: EVM,
      value: "2.5",
      tokenAddress: RECIPIENT,
      category: "erc20",
      metadata: { type: "transferReceived" },
    });
    expect(mock.httpClient.listEthTransactionHistory).toHaveBeenCalledWith(
      expect.objectContaining({ paginationOptions: { limit: "5" } }),
    );
  });

  it("falls back to the activity log when indexed history is off (403)", async () => {
    const mock = mockTurnkeyClient();
    mock.httpClient.listEthTransactionHistory.mockRejectedValue(
      new TurnkeyRequestError({ code: 7, message: "off", details: null }),
    );
    mock.httpClient.getActivities.mockResolvedValue({
      activities: [
        {
          id: "act-1",
          createdAt: { seconds: "1767225600", nanos: "0" },
          intent: {
            ethSendTransactionIntent: {
              caip2: "eip155:84532",
              from: EVM,
              to: RECIPIENT,
              value: "1000000000000000",
              data: "0x",
            },
          },
          result: { ethSendTransactionResult: { sendTransactionStatusId: "status-1" } },
        },
        {
          id: "act-other-chain",
          createdAt: { seconds: "1767225601", nanos: "0" },
          intent: { ethSendTransactionIntent: { caip2: "eip155:1", from: EVM, to: RECIPIENT } },
          result: {},
        },
      ],
    });
    const { adapter } = buildAdapter(mock);
    const rows = await adapter.getTransactions({ chainId: 84532 });
    expect(rows).toEqual([
      expect.objectContaining({
        hash: "0xmined",
        uniqueId: "act-1",
        value: "0.001",
        timestamp: "2026-01-01T00:00:00Z",
      }),
    ]);
  });

  it("rethrows a dead session instead of falling back", async () => {
    const mock = mockTurnkeyClient();
    mock.httpClient.listEthTransactionHistory.mockRejectedValue(
      new TurnkeyRequestError({ code: 16, message: "x", details: null }),
    );
    mock.refreshSession.mockRejectedValue(new Error("refresh failed"));
    const { adapter } = buildAdapter(mock);
    await expect(adapter.getTransactions({ chainId: 84532 })).rejects.toMatchObject({ code: "RAIN_201" });
    expect(mock.httpClient.getActivities).not.toHaveBeenCalled();
  });
});

describe("Turnkey error mapping", () => {
  it.each([
    [new TurnkeyError("expired", "SESSION_EXPIRED" as never), "tokenExpired"],
    [new TurnkeyError("cancel", "USER_CANCELED" as never), "userRejected"],
    [new TurnkeyError("bad code", "INVALID_OTP_CODE" as never), "invalidLoginCode"],
    [
      new TurnkeyError(
        "verify",
        "VERIFY_OTP_ERROR" as never,
        new TurnkeyRequestError({ code: 2, message: "Invalid OTP code (status=400)", details: null }),
      ),
      "invalidLoginCode",
    ],
    [new TurnkeyNetworkError("forbidden", 403), "unauthorized"],
    [new TurnkeyNetworkError("down", 503), "networkError"],
    [new TurnkeyRequestError({ code: 16, message: "unauthenticated", details: null }), "tokenExpired"],
    [new TurnkeyRequestError({ code: 14, message: "unavailable", details: null }), "networkError"],
    [
      new TurnkeyError(
        "wrapped",
        "ETH_SEND_TRANSACTION_ERROR" as never,
        new TurnkeyRequestError({ code: 16, message: "x", details: null }),
      ),
      "tokenExpired",
    ],
    [
      new TurnkeyError("wrapped", "SIGN_MESSAGE_ERROR" as never, new Error("user rejected the request")),
      "userRejected",
    ],
  ])("%s -> %s", (error, kind) => {
    expect(mapTurnkeyError(error)?.kind).toBe(kind);
  });

  it("ignores non-Turnkey errors", () => {
    expect(mapTurnkeyError(new Error("other"))).toBeUndefined();
  });
});

describe("TurnkeyProvider (bring-your-own)", () => {
  it("advertises export + multiChain, plus gasSponsorship by default", () => {
    const mock = mockTurnkeyClient();
    expect([...new TurnkeyProvider({ client: asClient(mock) }).capabilities]).toEqual([
      Capability.export,
      Capability.multiChain,
      Capability.gasSponsorship,
    ]);
    expect(
      new TurnkeyProvider({ client: asClient(mock), sponsorGas: false }).capabilities.has("gasSponsorship"),
    ).toBe(false);
  });

  it("validates its config and session policy at construction", () => {
    expect(() => new TurnkeyProvider({} as never)).toThrow(expect.objectContaining({ code: "RAIN_102" }));
    expect(
      () =>
        new TurnkeyProvider({
          client: asClient(mockTurnkeyClient()),
          sessionPolicy: { refreshBufferSeconds: -1 },
        }),
    ).toThrow(expect.objectContaining({ code: "RAIN_102" }));
  });

  it("resolves through RainSdk, sends sponsored, and gates uncovered chains", async () => {
    const mock = mockTurnkeyClient();
    const { fetchFn } = rpcFetch(() => "0x0");
    const rain = await RainSdk.builder()
      .rpcEndpoints(ENDPOINTS)
      .jsonRpcClient(new JsonRpcClient({ fetchFn }))
      .register(new TurnkeyProvider({ client: asClient(mock) }))
      .build();
    const client = await rain.provider("turnkey");
    await expect(client.sendNative({ chainId: 84532, to: RECIPIENT, amount: "0.01" })).resolves.toEqual({
      transactionHash: "0xmined",
    });
    expect(mock.ethSendTransaction.mock.calls[0]?.[0]).toMatchObject({
      transaction: { sponsor: true, gasStationNonce: "42" },
    });
    await expect(client.sendNative({ chainId: 43114, to: RECIPIENT, amount: "0.01" })).rejects.toMatchObject({
      code: "RAIN_104",
    });
  });

  it("exposes session state and refresh, and close is terminal for export", async () => {
    const mock = mockTurnkeyClient();
    const onSessionExpired = vi.fn();
    const provider = new TurnkeyProvider({ client: asClient(mock), onSessionExpired });
    const states: string[] = [];
    const unsubscribe = provider.sessionState.subscribe((s) => states.push(s.status));
    await vi.waitFor(() => expect(states).toEqual(["loading", "active"]));
    await provider.refreshSession();
    expect(mock.refreshSession).toHaveBeenCalledOnce();
    unsubscribe();
    provider.close();
    await expect(provider.exportRecoveryPhraseValue()).rejects.toMatchObject({ code: "RAIN_102" });
  });
});

describe("Turnkey export", () => {
  function exporter(mock = mockTurnkeyClient(), decrypted = "abandon ".repeat(11).concat("about")) {
    const sessions = new SessionCoordinator(turnkeySessionBackend(asClient(mock)));
    const decryptExportBundle = vi.fn(async () => decrypted);
    const stamper = {
      init: vi.fn(async () => "frame-public-key"),
      injectWalletExportBundle: vi.fn(async () => true),
      injectKeyExportBundle: vi.fn(async () => true),
      clear: vi.fn(),
    };
    const IframeStamper = vi.fn(function (this: unknown) {
      return stamper;
    });
    const instance = new TurnkeyExporter(asClient(mock), sessions, "https://frames.example", {
      loadCrypto: async () => ({
        generateP256KeyPair: () => ({
          privateKey: "embedded-private",
          publicKeyUncompressed: "embedded-public",
        }),
        decryptExportBundle,
      }),
      loadIframe: async () => ({
        IframeStamper: IframeStamper as never,
        KeyFormat: { Hexadecimal: "HEXADECIMAL", Solana: "SOLANA" },
      }),
    });
    return { instance, mock, decryptExportBundle, stamper, IframeStamper };
  }

  it("exports the phrase of the wallet carrying the Ethereum account", async () => {
    const { instance, mock, decryptExportBundle } = exporter();
    mock.fetchWallets.mockResolvedValue([
      {
        walletId: "legacy-sol",
        source: "embedded",
        accounts: [{ addressFormat: "ADDRESS_FORMAT_SOLANA", address: SOL }],
      },
      {
        walletId: "main",
        source: "embedded",
        accounts: [{ addressFormat: "ADDRESS_FORMAT_ETHEREUM", address: EVM }],
      },
    ]);
    await expect(instance.recoveryPhraseValue()).resolves.toBe("abandon ".repeat(11).concat("about"));
    expect(mock.exportWallet).toHaveBeenCalledWith({
      walletId: "main",
      targetPublicKey: "embedded-public",
      organizationId: "org-1",
    });
    expect(decryptExportBundle).toHaveBeenCalledWith(
      expect.objectContaining({ returnMnemonic: true, embeddedKey: "embedded-private" }),
    );
  });

  it("formats keys to the cross-platform contract and rejects malformed output", async () => {
    await expect(exporter(undefined, "ABCDEF").instance.privateKeyValue("ethereum")).resolves.toBe(
      `0x${"0".repeat(58)}abcdef`,
    );
    await expect(exporter(undefined, "4444").instance.privateKeyValue("solana")).rejects.toMatchObject({
      code: "RAIN_502",
    });
    const { instance, decryptExportBundle } = exporter(
      undefined,
      "5MaiiCavjCmn9Hs1o3eznqDEhRwxo7pXiAYez7keQUviUkauRiTMD8DrESdrNjN8zd9mTmVhRvBJeg5vhyvgrAhG",
    );
    await expect(instance.privateKeyValue("solana")).resolves.toHaveLength(88);
    expect(decryptExportBundle).toHaveBeenCalledWith(expect.objectContaining({ keyFormat: "SOLANA" }));
  });

  it("mounts the frame, injects the bundle encrypted to the frame's key, and close removes it", async () => {
    const { instance, mock, stamper, IframeStamper } = exporter();
    const container = {} as HTMLElement;
    const frame = await instance.privateKeyFrame("solana", { container });
    expect(IframeStamper).toHaveBeenCalledWith(
      expect.objectContaining({ iframeUrl: "https://frames.example", iframeContainer: container }),
    );
    expect(mock.exportWalletAccount).toHaveBeenCalledWith({
      address: SOL,
      targetPublicKey: "frame-public-key",
      organizationId: "org-1",
    });
    expect(stamper.injectKeyExportBundle).toHaveBeenCalledWith("account-bundle", "org-1", "SOLANA", SOL);
    frame.close();
    frame.close();
    expect(stamper.clear).toHaveBeenCalledOnce();
  });

  it("removes the frame when injection fails", async () => {
    const { instance, stamper } = exporter();
    stamper.injectWalletExportBundle.mockRejectedValue(new Error("frame error"));
    await expect(instance.recoveryPhraseFrame({ container: {} as HTMLElement })).rejects.toMatchObject({
      code: "RAIN_501",
    });
    expect(stamper.clear).toHaveBeenCalledOnce();
  });
});
