import { encodeFunctionResult } from "viem";
import { describe, expect, it, vi } from "vitest";
import { RainError } from "../src/core/RainError";
import { RainSdkManager, type SolanaWithdrawComposer } from "../src/core/RainSdkManager";
import { UnsignedSolanaTransfer } from "../src/models/UnsignedSolanaTransfer";
import type { WalletProvider } from "../src/provider/WalletProvider";
import { collateralAbi } from "../src/services/chain-reader/abi";
import { EvmChainReader } from "../src/services/chain-reader/EvmChainReader";
import { JsonRpcClient } from "../src/services/chain-reader/JsonRpcClient";
import { TokenMetadataStore } from "../src/services/token-store/TokenMetadataStore";
import { TransactionBuilder } from "../src/services/transaction-builder/TransactionBuilder";
import { MAX_UINT256 } from "../src/utils/amounts";
import { BASE_SEPOLIA_USDC, MockChainReader, mockWallet, rpcFetch, WALLET, word } from "./helpers";

const ADDRESSES = {
  proxyAddress: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
  controllerAddress: "0x5555555555555555555555555555555555555555",
  tokenAddress: BASE_SEPOLIA_USDC,
  recipientAddress: "0xfedcbafedcbafedcbafedcbafedcbafedcbafedc",
};
const ADMIN_SIGNATURE = {
  salt: "ERERERERERERERERERERERERERERERERERERERERERE=",
  signature: `0x${"42".repeat(65)}`,
  expiresAt: "1735689600",
};
const WITHDRAW = {
  chainId: 84532,
  addresses: ADDRESSES,
  amount: "1",
  decimals: 6,
  adminSignature: ADMIN_SIGNATURE,
};

function setup(wallet: WalletProvider = mockWallet(), solana?: SolanaWithdrawComposer) {
  const reader = new MockChainReader();
  reader.ethCallResults.set(
    "0x4ab3be98",
    encodeFunctionResult({ abi: collateralAbi, functionName: "adminNonce", result: 3n }),
  );
  reader.ethCallResults.set(
    "0x24d7806c",
    encodeFunctionResult({ abi: collateralAbi, functionName: "isAdmin", result: true }),
  );
  const manager = new RainSdkManager({
    walletProvider: wallet,
    providerId: "custom",
    capabilities: new Set(),
    rpcEndpoints: { 84532: "https://sepolia.base.org", 901: "https://api.devnet.solana.com" },
    tokenStore: new TokenMetadataStore(reader),
    chainReader: reader,
    transactionBuilder: new TransactionBuilder(reader),
    solanaWithdrawComposer: solana ?? { composeWithdraw: vi.fn() },
    authPullChainIds: new Set([84532]),
    authPullTokenAddresses: { 84532: BASE_SEPOLIA_USDC },
    approvalConfirmationIntervalMs: 0,
  });
  return { manager, reader, wallet };
}

describe("withdrawals", () => {
  it("withdrawCollateral checks admin, signs EIP-712 and sends withdrawAsset to the controller", async () => {
    const { manager, wallet, reader } = setup();
    expect(await manager.withdrawCollateral(WITHDRAW)).toBe("0xhash");
    expect(wallet.signTypedData).toHaveBeenCalledWith(84532, WALLET, expect.stringContaining('"nonce":"3"'));
    const sent = vi.mocked(wallet.sendTransaction).mock.calls[0]?.[0];
    expect(sent).toMatchObject({
      chainId: 84532,
      from: WALLET,
      to: ADDRESSES.controllerAddress,
      value: "0x0",
    });
    expect(sent?.data.startsWith("0x4b268241")).toBe(true);
    expect(reader.ethCalls.map((c) => c.data.slice(0, 10))).toEqual(["0x24d7806c", "0x4ab3be98"]);
  });

  it("uses a caller-supplied nonce without reading the chain", async () => {
    const { manager, wallet, reader } = setup();
    await manager.withdrawCollateral({ ...WITHDRAW, nonce: 9n });
    expect(wallet.signTypedData).toHaveBeenCalledWith(84532, WALLET, expect.stringContaining('"nonce":"9"'));
    expect(reader.ethCalls.map((c) => c.data.slice(0, 10))).toEqual(["0x24d7806c"]);
  });

  it("blocks a definitive non-admin with WalletNotAuthorized, proceeds when unknown", async () => {
    const { manager, reader, wallet } = setup();
    reader.ethCallResults.set(
      "0x24d7806c",
      encodeFunctionResult({ abi: collateralAbi, functionName: "isAdmin", result: false }),
    );
    await expect(manager.withdrawCollateral(WITHDRAW)).rejects.toMatchObject({ code: "RAIN_407" });
    expect(wallet.signTypedData).not.toHaveBeenCalled();
    reader.ethCallResults.set("0x24d7806c", new Error("no isAdmin"));
    await expect(manager.withdrawCollateral(WITHDRAW)).resolves.toBe("0xhash");
  });

  it("fails closed before any read or prompt when the provider cannot send on the chain", async () => {
    const wallet = mockWallet({
      requireSendSupport: (chainId) => {
        throw new RainError.ChainNotSupported(chainId, "no broadcast");
      },
    });
    const { manager, reader } = setup(wallet);
    await expect(manager.withdrawCollateral(WITHDRAW)).rejects.toMatchObject({ code: "RAIN_104" });
    expect(reader.ethCalls).toHaveLength(0);
    expect(wallet.signTypedData).not.toHaveBeenCalled();
    await expect(manager.prepareWithdrawal(WITHDRAW)).resolves.toMatchObject({ type: "evm" });
  });

  it("maps a revert on the withdrawal path to WithdrawalRevertedByNetwork (RAIN_405)", async () => {
    const wallet = mockWallet({
      sendTransaction: vi.fn(async () => {
        throw new RainError.TransactionSimulationFailed(new Error("execution reverted"), "0xdead");
      }),
    });
    const { manager } = setup(wallet);
    const error = await manager.withdrawCollateral(WITHDRAW).catch((e) => e);
    expect(error).toMatchObject({ code: "RAIN_405", transactionId: "0xdead" });
  });

  it("validates amount and decimals before touching the wallet", async () => {
    const { manager, wallet } = setup();
    await expect(manager.withdrawCollateral({ ...WITHDRAW, amount: "0" })).rejects.toMatchObject({
      code: "RAIN_406",
    });
    await expect(manager.withdrawCollateral({ ...WITHDRAW, amount: "1.0000001" })).rejects.toMatchObject({
      code: "RAIN_406",
    });
    await expect(manager.withdrawCollateral({ ...WITHDRAW, chainId: -1 })).rejects.toMatchObject({
      code: "RAIN_102",
    });
    expect(wallet.sendTransaction).not.toHaveBeenCalled();
  });

  it("estimates a prepared withdrawal without signing again, and refuses Solana", async () => {
    const { manager, wallet } = setup();
    const prepared = await manager.prepareWithdrawal(WITHDRAW);
    expect(wallet.signTypedData).toHaveBeenCalledOnce();
    expect(await manager.estimateWithdrawalFee({ chainId: 84532, prepared })).toBe("0.0001");
    expect(wallet.signTypedData).toHaveBeenCalledOnce();
    await expect(manager.estimateWithdrawalFee({ ...WITHDRAW, chainId: 901 })).rejects.toMatchObject({
      code: "RAIN_502",
    });
  });

  it("composes a Solana withdrawal with the provider's sponsorship and sends it through the provider", async () => {
    const unsigned = new UnsignedSolanaTransfer(new Uint8Array([1, 2]), "hash");
    const composeWithdraw = vi.fn(async () => unsigned);
    const sendSolanaTransaction = vi.fn(async () => "sig");
    const wallet = mockWallet({ sponsorsFees: () => true, sendSolanaTransaction });
    const { manager } = setup(wallet, { composeWithdraw });
    expect(await manager.withdrawCollateral({ ...WITHDRAW, chainId: 901 })).toBe("sig");
    expect(composeWithdraw).toHaveBeenCalledWith(
      expect.objectContaining({ amountBaseUnits: 1_000_000n, sponsoredFees: true }),
    );
    expect(sendSolanaTransaction).toHaveBeenCalledWith(901, unsigned);
    const prepared = await manager.prepareWithdrawal({ ...WITHDRAW, chainId: 901 });
    expect(prepared.type).toBe("solana");
    expect(composeWithdraw).toHaveBeenLastCalledWith(expect.objectContaining({ sponsoredFees: false }));
  });
});

describe("sends", () => {
  it("checksums an EVM recipient and rejects a malformed one", async () => {
    const { manager, wallet } = setup();
    await manager.sendNative({ chainId: 84532, to: ADDRESSES.recipientAddress, amount: "0.1" });
    expect(wallet.sendNativeToken).toHaveBeenCalledWith(
      84532,
      "0xfeDcbaFEdcBaFEDcbAfedcBAfeDCBAFeDCBafEdc",
      "0.1",
    );
    await expect(manager.sendNative({ chainId: 84532, to: "0x12", amount: "1" })).rejects.toMatchObject({
      kind: "invalidRecipient",
    });
  });

  it("resolves token decimals from the registry and refuses to guess", async () => {
    const { manager, wallet } = setup();
    await manager.sendToken({
      chainId: 84532,
      contractAddress: BASE_SEPOLIA_USDC,
      to: ADDRESSES.recipientAddress,
      amount: "1",
    });
    expect(vi.mocked(wallet.sendToken).mock.calls[0]?.[0]).toMatchObject({ decimals: 6 });
    await expect(
      manager.sendToken({
        chainId: 84532,
        contractAddress: "0x3333333333333333333333333333333333333333",
        to: ADDRESSES.recipientAddress,
        amount: "1",
      }),
    ).rejects.toMatchObject({ kind: "tokenNotFound" });
  });

  it("refuses a token contract with a wrong checksum, decimals given or not", async () => {
    const { manager, wallet } = setup();
    const send = { chainId: 84532, to: ADDRESSES.recipientAddress, amount: "1" };
    const contractAddress = BASE_SEPOLIA_USDC.replace("Cb", "cb");
    await expect(manager.sendToken({ ...send, contractAddress, decimals: 6 })).rejects.toMatchObject({
      code: "RAIN_102",
    });
    await expect(manager.sendToken({ ...send, contractAddress })).rejects.toMatchObject({ code: "RAIN_102" });
    expect(wallet.sendToken).not.toHaveBeenCalled();
  });

  it("passes Solana sends through with 0 decimals when unspecified", async () => {
    const { manager, wallet } = setup();
    await manager.sendToken({ chainId: 901, contractAddress: "mint", to: "recipient", amount: "1" });
    expect(vi.mocked(wallet.sendToken).mock.calls[0]?.[0]).toMatchObject({
      decimals: 0,
      toAddress: "recipient",
    });
  });

  it("maps a vendor error to a RainError", async () => {
    const wallet = mockWallet({
      sendNativeToken: vi.fn(async () => {
        throw new Error("User rejected the request");
      }),
    });
    const { manager } = setup(wallet);
    await expect(
      manager.sendNative({ chainId: 84532, to: ADDRESSES.recipientAddress, amount: "1" }),
    ).rejects.toMatchObject({
      code: "RAIN_401",
    });
  });
});

describe("getAllBalances", () => {
  it("drops a failing chain but surfaces an expired session", async () => {
    const getBalances = vi.fn(async (chainId: number) => {
      if (chainId === 901) throw new Error("rpc down");
      return [{ chainId } as never];
    });
    const { manager } = setup(mockWallet({ getBalances }));
    expect(await manager.getAllBalances()).toEqual([{ chainId: 84532 }]);
    getBalances.mockRejectedValue(new RainError.TokenExpired());
    await expect(manager.getAllBalances()).rejects.toMatchObject({ code: "RAIN_201" });
  });
});

describe("Auth Pull", () => {
  const approval = { chainId: 84532, contractAddress: BASE_SEPOLIA_USDC, spender: ADDRESSES.proxyAddress };

  it("approves unlimited by default and scales an explicit amount", async () => {
    const { manager, wallet } = setup();
    await manager.approveTokenAllowance(approval);
    expect(vi.mocked(wallet.sendTransaction).mock.calls[0]?.[0].data.endsWith("f".repeat(64))).toBe(true);
    await manager.approveTokenAllowance({ ...approval, amount: "250" });
    expect(vi.mocked(wallet.sendTransaction).mock.calls[1]?.[0].data.endsWith("0ee6b280")).toBe(true);
  });

  it("fails closed on a wrong spender, token or chain, and on Solana", async () => {
    const { manager, wallet } = setup();
    await expect(manager.approveTokenAllowance({ ...approval, spender: "0x12" })).rejects.toThrow(
      /Invalid spender/,
    );
    await expect(
      manager.approveTokenAllowance({ ...approval, spender: `0x${"0".repeat(40)}` }),
    ).rejects.toThrow(/zero address/);
    await expect(
      manager.approveTokenAllowance({
        ...approval,
        contractAddress: "0x3333333333333333333333333333333333333333",
      }),
    ).rejects.toThrow(/configured Auth Pull token/);
    await expect(manager.approveTokenAllowance({ ...approval, chainId: 8453 })).rejects.toThrow(
      /not an Auth Pull chain/,
    );
    await expect(manager.approveTokenAllowance({ ...approval, chainId: 901 })).rejects.toMatchObject({
      code: "RAIN_502",
    });
    await expect(manager.approveTokenAllowance({ ...approval, amount: "-1" })).rejects.toMatchObject({
      code: "RAIN_406",
    });
    expect(wallet.sendTransaction).not.toHaveBeenCalled();
  });

  it("refuses a non-zero approval or estimate unless the spender says the wallet is its admin", async () => {
    const { manager, reader, wallet } = setup();
    const isAdmin = (answer: string | Error) => reader.ethCallResults.set("0x24d7806c", answer);

    isAdmin(`0x${word(0)}`);
    await expect(manager.approveTokenAllowance(approval)).rejects.toMatchObject({ code: "RAIN_407" });
    await expect(manager.estimateApprovalFee({ ...approval, amount: "1" })).rejects.toMatchObject({
      code: "RAIN_407",
    });
    isAdmin("0x");
    await expect(manager.approveTokenAllowance(approval)).rejects.toThrow(/not a collateral contract/);
    isAdmin(new RainError.NetworkError("down"));
    await expect(manager.approveTokenAllowance(approval)).rejects.toMatchObject({ code: "RAIN_301" });
    expect(wallet.sendTransaction).not.toHaveBeenCalled();

    reader.ethCalls.length = 0;
    reader.allowances = [0n];
    await manager.approveTokenAllowance({ ...approval, amount: "0" });
    await manager.getTokenAllowance(approval);
    expect(reader.ethCalls.some((call) => call.data.startsWith("0x24d7806c"))).toBe(false);
    expect(wallet.sendTransaction).toHaveBeenCalledOnce();
  });

  const rpcError = (code: number, message: string, data?: string) => () => {
    throw Object.assign(new Error(message), { code, data });
  };

  it.each([
    ["an admin", () => `0x${word(1)}`, "admin"],
    ["not an admin", () => `0x${word(0)}`, "notAdmin"],
    ["a revert", rpcError(3, "execution reverted"), "notCollateral"],
    ["code 3 without the word revert", rpcError(3, "boom"), "notCollateral"],
    ["revert in the error data only", rpcError(-32015, "VM error", "Reverted 0x"), "notCollateral"],
    ["no data", () => "0x", "notCollateral"],
    ["another word", () => `0x${word(2)}`, "notCollateral"],
    ["a partial word", () => "0x01", "RAIN_502"],
    ["another RPC error", rpcError(-32603, "boom"), "RAIN_502"],
  ])("sorts a node's isAdmin answer: %s", async (_case, answer, expected) => {
    const { fetchFn } = rpcFetch(answer);
    const reader = new EvmChainReader({ 84532: "https://base-sepolia.test" }, new JsonRpcClient({ fetchFn }));
    const check = await new TransactionBuilder(reader).collateralAdminCheck(
      84532,
      ADDRESSES.proxyAddress,
      WALLET,
    );
    expect(check.type === "failed" ? check.error.code : check.type).toBe(expected);
  });

  it("is disabled without a config", async () => {
    const reader = new MockChainReader();
    const manager = new RainSdkManager({
      walletProvider: mockWallet(),
      providerId: "custom",
      capabilities: new Set(),
      rpcEndpoints: { 84532: "https://sepolia.base.org" },
      tokenStore: new TokenMetadataStore(reader),
      chainReader: reader,
      transactionBuilder: new TransactionBuilder(reader),
      solanaWithdrawComposer: { composeWithdraw: vi.fn() },
    });
    await expect(manager.getTokenAllowance(approval)).rejects.toThrow(/Auth Pull is disabled/);
  });

  it("reads the allowance with the token's decimals", async () => {
    const { manager, reader } = setup();
    reader.allowances = [MAX_UINT256];
    const allowance = await manager.getTokenAllowance(approval);
    expect(allowance).toMatchObject({ owner: WALLET, isUnlimited: true, decimals: 6 });
    expect(allowance.covers("1000000")).toBe(true);
  });

  it("confirms at the receipt's block once mined", async () => {
    const { manager, reader } = setup();
    reader.receipts = [null, null, { succeeded: true, blockNumber: "0x20" }];
    reader.allowances = [new Error("node behind"), 250_000_000n];
    const allowance = await manager.confirmTokenAllowance({
      ...approval,
      amount: "250",
      transactionHash: `0x${"ab".repeat(32)}`,
    });
    expect(allowance.rawAmount).toBe(250_000_000n);
    expect(reader.allowanceReads).toEqual(["0x20", "0x20"]);
  });

  it("throws TransactionPending carrying the hash when the window lapses", async () => {
    const { manager, reader } = setup();
    reader.receipts = [null];
    const hash = `0x${"cd".repeat(32)}`;
    await expect(manager.confirmTokenAllowance({ ...approval, transactionHash: hash })).rejects.toMatchObject(
      {
        code: "RAIN_302",
        statusId: hash,
      },
    );
  });

  it("reports a reverted approval and a mismatched allowance", async () => {
    const { manager, reader } = setup();
    reader.receipts = [{ succeeded: false, blockNumber: "0x1" }];
    await expect(
      manager.confirmTokenAllowance({ ...approval, transactionHash: `0x${"ab".repeat(32)}` }),
    ).rejects.toMatchObject({
      code: "RAIN_403",
    });
    reader.receipts = [{ succeeded: true, blockNumber: "0x1" }];
    reader.allowances = [5n];
    await expect(
      manager.confirmTokenAllowance({ ...approval, amount: "0", transactionHash: `0x${"ab".repeat(32)}` }),
    ).rejects.toThrow(/Revoke mined/);
  });
});

describe("generateAddressQRCode", () => {
  it("renders a PNG blob, a data URL and SVG for the wallet address", async () => {
    const { manager } = setup();
    const blob = await manager.generateAddressQRCode();
    expect(blob.type).toBe("image/png");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect([...bytes.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(new DataView(bytes.buffer).getUint32(16)).toBe(256);
    expect(await manager.generateAddressQRCode({ format: "dataUrl", dimension: 128 })).toMatch(
      /^data:image\/png;base64,/,
    );
    expect(await manager.generateAddressQRCode({ format: "svg", address: "abc" })).toMatch(/^<svg/);
    await expect(manager.generateAddressQRCode({ foregroundColor: "red" })).rejects.toMatchObject({
      code: "RAIN_102",
    });
  });
});
