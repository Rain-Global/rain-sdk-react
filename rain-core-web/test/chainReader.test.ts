import { encodeAbiParameters, encodeFunctionResult, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { isRainError } from "../src/core/RainError";
import { multicall3Abi } from "../src/services/chain-reader/abi";
import { EvmChainReader } from "../src/services/chain-reader/EvmChainReader";
import { JsonRpcClient } from "../src/services/chain-reader/JsonRpcClient";
import { MULTICALL3_CANONICAL_ADDRESS, Multicall3 } from "../src/services/chain-reader/Multicall3";
import { rpcFetch, WALLET, word } from "./helpers";

const RPC = "https://rpc.test";
const USDC = {
  chainId: 84532,
  address: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
  symbol: "USDC",
  decimals: 6,
};
const BAD = {
  chainId: 84532,
  address: "0x2222222222222222222222222222222222222222",
  symbol: "BAD",
  decimals: 18,
};

function reader(handler: Parameters<typeof rpcFetch>[0], chainId = 84532) {
  const mock = rpcFetch(handler);
  return {
    reader: new EvmChainReader({ [chainId]: RPC }, new JsonRpcClient({ fetchFn: mock.fetchFn })),
    calls: mock.calls,
  };
}

describe("JsonRpcClient", () => {
  it("maps a revert to TransactionSimulationFailed (RAIN_403)", async () => {
    const { fetchFn } = rpcFetch(() => {
      throw Object.assign(new Error("execution reverted: nope"), { code: 3 });
    });
    const rpc = new JsonRpcClient({ fetchFn });
    await expect(rpc.call(RPC, "eth_call", [])).rejects.toMatchObject({ code: "RAIN_403" });
  });

  it("maps an HTTP failure to NetworkError (RAIN_301)", async () => {
    const fetchFn = (async () => new Response("bad gateway", { status: 502 })) as unknown as typeof fetch;
    const rpc = new JsonRpcClient({ fetchFn });
    const error: unknown = await rpc.call(RPC, "eth_blockNumber").catch((e: unknown) => e);
    expect(isRainError(error)).toBe(true);
    expect(isRainError(error) && error.code).toBe("RAIN_301");
  });

  it("refuses redirects", async () => {
    const fetchFn = vi.fn(
      async (_url: unknown, _init?: RequestInit) =>
        new Response(null, { status: 307, headers: { location: "https://elsewhere.test" } }),
    );
    const rpc = new JsonRpcClient({ fetchFn: fetchFn as unknown as typeof fetch });
    await expect(rpc.call(RPC, "eth_chainId")).rejects.toMatchObject({
      code: "RAIN_301",
      message: expect.stringContaining("redirect"),
    });
    expect(fetchFn.mock.calls[0]?.[1]).toMatchObject({ redirect: "manual" });
  });

  it("rejects an unparseable RPC URL with InvalidRpcUrl (RAIN_103)", async () => {
    await expect(new JsonRpcClient().call("not a url", "eth_chainId")).rejects.toMatchObject({
      code: "RAIN_103",
    });
  });
});

describe("EvmChainReader", () => {
  it("batches native + token balances through Multicall3 and drops a reverted token", async () => {
    const { reader: r, calls } = reader((method, params) => {
      expect(method).toBe("eth_call");
      const call = params[0] as { to: string; data: string };
      expect(call.to).toBe(MULTICALL3_CANONICAL_ADDRESS);
      return encodeFunctionResult({
        abi: multicall3Abi,
        functionName: "aggregate3",
        result: [
          { success: true, returnData: `0x${word(10n ** 18n)}` },
          { success: true, returnData: `0x${word(2_500_000)}` },
          { success: false, returnData: "0x" },
        ],
      });
    });
    const balances = await r.getBalances(84532, WALLET, [USDC, BAD]);
    expect(calls).toHaveLength(1);
    expect(balances).toHaveLength(2);
    expect(balances[0]).toMatchObject({
      token: { type: "native" },
      rawAmount: 10n ** 18n,
      symbol: "ETH",
      decimalAmount: "1",
    });
    expect(balances[1]).toMatchObject({
      token: { type: "contract", address: USDC.address },
      rawAmount: 2_500_000n,
      decimalAmount: "2.5",
    });
  });

  it("fails the batch when the native leg reverts", async () => {
    const { reader: r } = reader(() =>
      encodeFunctionResult({
        abi: multicall3Abi,
        functionName: "aggregate3",
        result: [{ success: false, returnData: "0x" }],
      }),
    );
    await expect(r.getBalances(84532, WALLET, [])).rejects.toMatchObject({ code: "RAIN_502" });
  });

  it("falls back to parallel calls on a chain without Multicall3", async () => {
    const { reader: r, calls } = reader((method, params) => {
      if (method === "eth_getBalance") return "0x5";
      const call = params[0] as { to: string };
      if (call.to === BAD.address) throw new Error("execution reverted");
      return `0x${word(7)}`;
    }, 999);
    const balances = await r.getBalances(999, WALLET, [
      { ...USDC, chainId: 999 },
      { ...BAD, chainId: 999 },
    ]);
    expect(calls.map((c) => c.method).sort()).toEqual(["eth_call", "eth_call", "eth_getBalance"]);
    expect(balances.map((b) => b.rawAmount)).toEqual([5n, 7n]);
  });

  it("never reads a malformed payload as zero", async () => {
    const { reader: r } = reader(() => "0xzz");
    await expect(r.getNativeBalance(84532, WALLET)).rejects.toMatchObject({ code: "RAIN_502" });
  });

  it("reads a mined receipt and its block, null while pending, and rejects a bad hash", async () => {
    const hash = `0x${"ab".repeat(32)}`;
    let pending = true;
    const { reader: r } = reader(() => (pending ? null : { status: "0x01", blockNumber: "0x10" }));
    expect(await r.getTransactionReceipt(84532, hash)).toBeNull();
    pending = false;
    expect(await r.getTransactionReceipt(84532, hash)).toEqual({ succeeded: true, blockNumber: "0x10" });
    await expect(r.getTransactionReceipt(84532, "0x12")).rejects.toMatchObject({ code: "RAIN_102" });
  });

  it("pins the allowance read to the requested block", async () => {
    const { reader: r, calls } = reader(() => `0x${word(42)}`);
    expect(await r.getErc20Allowance(84532, USDC.address, WALLET, WALLET, "0x10")).toBe(42n);
    expect(calls[0]?.params[1]).toBe("0x10");
  });

  it("decodes ABI-string and legacy bytes32 symbols", async () => {
    const abiString = encodeAbiParameters([{ type: "string" }], ["USDC"]);
    const bytes32 = `0x${Buffer.from("MKR").toString("hex").padEnd(64, "0")}` as Hex;
    let next: string = abiString;
    const { reader: r } = reader(() => next);
    expect(await r.getSymbol(84532, USDC.address)).toBe("USDC");
    next = bytes32;
    expect(await r.getSymbol(84532, USDC.address)).toBe("MKR");
  });

  it("throws InvalidConfig for a chain with no RPC endpoint", async () => {
    const { reader: r } = reader(() => "0x0");
    await expect(r.getNativeBalance(1, WALLET)).rejects.toMatchObject({ code: "RAIN_102" });
  });
});

describe("Multicall3 deployments", () => {
  it("knows the canonical address and the zkSync Era exception", () => {
    expect(Multicall3.address(8453)).toBe(MULTICALL3_CANONICAL_ADDRESS);
    expect(Multicall3.address(324)).toBe("0xF9cda624FBC7e059355ce98a31693d299FACd963");
    expect(Multicall3.address(43113)).toBeUndefined();
  });
});
