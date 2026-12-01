import { hashTypedData } from "viem";
import { describe, expect, it } from "vitest";
import { ERC20Calldata } from "../src/services/chain-reader/abi";
import {
  eip712WithdrawJson,
  TransactionBuilder,
} from "../src/services/transaction-builder/TransactionBuilder";
import { MAX_UINT256 } from "../src/utils/amounts";
import { APPROVAL_SPENDER, MockChainReader, WALLET, word } from "./helpers";

const builder = new TransactionBuilder(new MockChainReader());

describe("withdrawAsset calldata (cross-platform golden, iOS WithdrawCalldataGoldenTests / Android WithdrawCalldataGoldenTest)", () => {
  const expected =
    "0x4b268241" +
    "000000000000000000000000abcdefabcdefabcdefabcdefabcdefabcdefabcd" +
    "0000000000000000000000009876543210987654321098765432109876543210" +
    "0000000000000000000000000000000000000000000000000000000005fd8220" +
    "000000000000000000000000fedcbafedcbafedcbafedcbafedcbafedcbafedc" +
    "0000000000000000000000000000000000000000000000000000000067748580" +
    "1111111111111111111111111111111111111111111111111111111111111111" +
    "0000000000000000000000000000000000000000000000000000000000000140" +
    "00000000000000000000000000000000000000000000000000000000000001c0" +
    "0000000000000000000000000000000000000000000000000000000000000200" +
    "0000000000000000000000000000000000000000000000000000000000000001" +
    "0000000000000000000000000000000000000000000000000000000000000041" +
    "4242424242424242424242424242424242424242424242424242424242424242" +
    "4242424242424242424242424242424242424242424242424242424242424242" +
    "4200000000000000000000000000000000000000000000000000000000000000" +
    "0000000000000000000000000000000000000000000000000000000000000001" +
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" +
    "0000000000000000000000000000000000000000000000000000000000000001" +
    "0000000000000000000000000000000000000000000000000000000000000020" +
    "0000000000000000000000000000000000000000000000000000000000000041" +
    "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" +
    "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" +
    "bb00000000000000000000000000000000000000000000000000000000000000";

  it("matches byte for byte", () => {
    const calldata = builder.buildWithdrawTransactionData({
      addresses: {
        proxyAddress: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
        controllerAddress: "0x5555555555555555555555555555555555555555",
        tokenAddress: "0x9876543210987654321098765432109876543210",
        recipientAddress: "0xfedcbafedcbafedcbafedcbafedcbafedcbafedc",
      },
      amount: "100.5",
      decimals: 6,
      executorSignature: {
        salt: "ERERERERERERERERERERERERERERERERERERERERERE=",
        signature: `0x${"42".repeat(65)}`,
        expiresAt: "1735689600",
      },
      walletSalt: new Uint8Array(32).fill(0xaa),
      walletSignature: `0x${"bb".repeat(65)}`,
    });
    expect(calldata).toBe(expected);
  });

  it("accepts an ISO-8601 expiry for the same instant", () => {
    const params = {
      addresses: {
        proxyAddress: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
        controllerAddress: "0x5555555555555555555555555555555555555555",
        tokenAddress: "0x9876543210987654321098765432109876543210",
        recipientAddress: "0xfedcbafedcbafedcbafedcbafedcbafedcbafedc",
      },
      amount: "100.5",
      decimals: 6,
      walletSalt: new Uint8Array(32).fill(0xaa),
      walletSignature: `0x${"bb".repeat(65)}`,
    };
    const iso = builder.buildWithdrawTransactionData({
      ...params,
      executorSignature: {
        salt: "ERERERERERERERERERERERERERERERERERERERERERE=",
        signature: `0x${"42".repeat(65)}`,
        expiresAt: "2025-01-01T00:00:00Z",
      },
    });
    expect(iso).toBe(expected);
  });

  it("rejects a wallet salt that is not 32 bytes and a short signature", () => {
    const base = {
      addresses: {
        proxyAddress: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
        controllerAddress: "0x5555555555555555555555555555555555555555",
        tokenAddress: "0x9876543210987654321098765432109876543210",
        recipientAddress: "0xfedcbafedcbafedcbafedcbafedcbafedcbafedc",
      },
      amount: "1",
      decimals: 6,
      executorSignature: {
        salt: "ERERERERERERERERERERERERERERERERERERERERERE=",
        signature: `0x${"42".repeat(65)}`,
        expiresAt: "1735689600",
      },
    };
    expect(() =>
      builder.buildWithdrawTransactionData({
        ...base,
        walletSalt: new Uint8Array(31),
        walletSignature: `0x${"bb".repeat(65)}`,
      }),
    ).toThrow(/RAIN_102/);
    expect(() =>
      builder.buildWithdrawTransactionData({
        ...base,
        walletSalt: new Uint8Array(32),
        walletSignature: `0x${"bb".repeat(64)}`,
      }),
    ).toThrow(/expected 65 bytes/);
  });
});

describe("ERC-20 calldata goldens (iOS Erc20ApproveCalldataGoldenTests / Erc20TransferCalldataGoldenTests)", () => {
  const paddedSpender = "0000000000000000000000005a6e6b0d5ea051cfff9b3dcc2aa8dac226458f29";

  it("approve: amount, unlimited and revoke", () => {
    expect(builder.buildErc20ApproveData(APPROVAL_SPENDER, 250_000_000n)).toBe(
      `0x095ea7b3${paddedSpender}000000000000000000000000000000000000000000000000000000000ee6b280`,
    );
    expect(builder.buildErc20ApproveData(APPROVAL_SPENDER, MAX_UINT256)).toBe(
      `0x095ea7b3${paddedSpender}${"f".repeat(64)}`,
    );
    expect(builder.buildErc20ApproveData(APPROVAL_SPENDER, 0n)).toBe(
      `0x095ea7b3${paddedSpender}${"0".repeat(64)}`,
    );
  });

  it("approve rejects an amount past uint256 max", () => {
    expect(() => builder.buildErc20ApproveData(APPROVAL_SPENDER, MAX_UINT256 + 1n)).toThrow(/RAIN_406/);
  });

  it("allowance(owner, spender)", () => {
    expect(ERC20Calldata.allowance(WALLET, APPROVAL_SPENDER)).toBe(
      `0xdd62ed3e0000000000000000000000001111111111111111111111111111111111111111${paddedSpender}`,
    );
  });

  it("transfer: amount, zero and uint256 max", () => {
    const recipient = "0x7f5c764cbc14f9669b88837ca1490cca17c31607";
    const paddedRecipient = "0000000000000000000000007f5c764cbc14f9669b88837ca1490cca17c31607";
    expect(builder.buildErc20TransferData(recipient, 1_000_000n)).toBe(
      `0xa9059cbb${paddedRecipient}${word(1_000_000)}`,
    );
    expect(builder.buildErc20TransferData(recipient, 0n)).toBe(`0xa9059cbb${paddedRecipient}${word(0)}`);
    expect(builder.buildErc20TransferData(recipient, MAX_UINT256)).toBe(
      `0xa9059cbb${paddedRecipient}${"f".repeat(64)}`,
    );
  });
});

describe("EIP-712 Withdraw message", () => {
  const fields = {
    chainId: 84532,
    verifyingContract: "0xABcdEFABcdEFabcdEfAbCdefabcdeFABcDEFabCD",
    salt: `0x${"aa".repeat(32)}`,
    user: "0x1111111111111111111111111111111111111111",
    asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    amount: 100_500_000n,
    recipient: "0xfeDcbaFEdcBaFEDcbAfedcBAfeDCBAFeDCBafEdc",
    nonce: 7n,
  };

  it("serializes with sorted keys, decimal-string uint256s and the Collateral v2 domain", () => {
    const json = eip712WithdrawJson(fields);
    const parsed = JSON.parse(json);
    expect(Object.keys(parsed)).toEqual(["domain", "message", "primaryType", "types"]);
    expect(parsed.domain).toEqual({
      chainId: 84532,
      name: "Collateral",
      salt: fields.salt,
      verifyingContract: fields.verifyingContract,
      version: "2",
    });
    expect(parsed.message).toEqual({
      amount: "100500000",
      asset: fields.asset,
      nonce: "7",
      recipient: fields.recipient,
      user: fields.user,
    });
  });

  it("hashes to the same digest viem computes for the typed data", () => {
    const parsed = JSON.parse(eip712WithdrawJson(fields));
    const { EIP712Domain: _, ...types } = parsed.types;
    const digest = hashTypedData({
      domain: { ...parsed.domain, chainId: BigInt(parsed.domain.chainId) },
      types,
      primaryType: "Withdraw",
      message: {
        ...parsed.message,
        amount: BigInt(parsed.message.amount),
        nonce: BigInt(parsed.message.nonce),
      },
    });
    expect(digest).toMatch(/^0x[0-9a-f]{64}$/);
    const direct = hashTypedData({
      domain: {
        name: "Collateral",
        version: "2",
        chainId: 84532n,
        verifyingContract: fields.verifyingContract as `0x${string}`,
        salt: fields.salt as `0x${string}`,
      },
      types: {
        Withdraw: [
          { name: "user", type: "address" },
          { name: "asset", type: "address" },
          { name: "amount", type: "uint256" },
          { name: "recipient", type: "address" },
          { name: "nonce", type: "uint256" },
        ],
      },
      primaryType: "Withdraw",
      message: {
        user: fields.user as `0x${string}`,
        asset: fields.asset as `0x${string}`,
        amount: fields.amount,
        recipient: fields.recipient as `0x${string}`,
        nonce: fields.nonce,
      },
    });
    expect(digest).toBe(direct);
  });
});
