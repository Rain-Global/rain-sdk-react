import { decodeFunctionResult, encodeFunctionData, type Hex, parseAbi } from "viem";
import { RainError } from "../../core/RainError";
import { RainLogger } from "../../core/RainLogger";
import { RainEIP712Message } from "../../models/RainEIP712Message";
import {
  decodeSignatureSalt,
  parseSignatureExpiry,
  type RainAdminSignature,
  RainWithdrawAddresses,
} from "../../models/RainWithdraw";
import { MAX_UINT256, toBaseUnits } from "../../utils/amounts";
import { bytesToHex, hexToBytes, strippingHexPrefix, validateAndChecksum } from "../../utils/hex";
import { collateralAbi, ERC20Calldata } from "../chain-reader/abi";
import type { ChainReader } from "../chain-reader/EvmChainReader";

const withdrawAssetAbi = parseAbi([
  "function withdrawAsset(address _collateralProxy, address _asset, uint256 _amount, address _recipient, uint256 _expiresAt, bytes32 _executorPublisherSalt, bytes _executorPublisherSignature, bytes32[] _adminSalts, bytes[] _adminSignatures, bool _directTransfer)",
]);

export type CollateralAdminCheck =
  | { readonly type: "admin" | "notAdmin" | "notCollateral" }
  | { readonly type: "failed"; readonly error: RainError };

export interface BuildEip712Params {
  chainId: number;
  walletAddress: string;
  addresses: RainWithdrawAddresses;
  /** Decimal string in whole token units. */
  amount: string;
  decimals: number;
  /** Omit to read the collateral's current `adminNonce()`. */
  nonce?: bigint | undefined;
}

export interface BuildWithdrawDataParams {
  addresses: RainWithdrawAddresses;
  amount: string;
  decimals: number;
  executorSignature: RainAdminSignature;
  /** The salt from the {@link RainEIP712Message} the wallet signed. */
  walletSalt: Uint8Array;
  /** The wallet's `0x` hex signature over that message (65 bytes). */
  walletSignature: string;
}

/**
 * Wallet-agnostic withdrawal building: the EIP-712 message, the collateral reads it needs, and the
 * `withdrawAsset` / ERC-20 calldata.
 *
 * @internal
 */
export class TransactionBuilder {
  readonly #chainReader: ChainReader;
  readonly #randomBytes: (length: number) => Uint8Array;

  constructor(chainReader: ChainReader, randomBytes = defaultRandomBytes) {
    this.#chainReader = chainReader;
    this.#randomBytes = randomBytes;
  }

  generateSalt(): Uint8Array {
    return this.#randomBytes(32);
  }

  /** Never defaults to zero: a zero nonce would produce a validly signed but wrong withdrawal. */
  async getLatestNonce(chainId: number, proxyAddress: string): Promise<bigint> {
    const proxy = validateAndChecksum(proxyAddress, "proxyAddress");
    const data = encodeFunctionData({ abi: collateralAbi, functionName: "adminNonce" });
    const hex = await this.#chainReader.ethCall(chainId, proxy, data);
    try {
      return decodeFunctionResult({ abi: collateralAbi, functionName: "adminNonce", data: hex as Hex });
    } catch (error) {
      throw new RainError.InternalError(`adminNonce call to ${proxy} returned no decodable value`, error);
    }
  }

  async collateralAdminCheck(
    chainId: number,
    proxyAddress: string,
    walletAddress: string,
  ): Promise<CollateralAdminCheck> {
    try {
      const proxy = validateAndChecksum(proxyAddress, "proxyAddress");
      const wallet = validateAndChecksum(walletAddress, "walletAddress");
      const data = encodeFunctionData({ abi: collateralAbi, functionName: "isAdmin", args: [wallet] });
      const words = strippingHexPrefix(await this.#chainReader.ethCall(chainId, proxy, data));
      if (!/^(?:[0-9a-fA-F]{64})*$/.test(words)) {
        throw new RainError.InternalError(`isAdmin call to ${proxy} returned no decodable value`);
      }
      if (words === "") return { type: "notCollateral" };
      const answer = BigInt(`0x${words.slice(0, 64)}`);
      if (answer === 1n) return { type: "admin" };
      return { type: answer === 0n ? "notAdmin" : "notCollateral" };
    } catch (error) {
      const failure = RainError.from(error);
      if (failure.kind === "transactionSimulationFailed") return { type: "notCollateral" };
      return {
        type: "failed",
        error:
          failure.kind === "providerError"
            ? new RainError.InternalError("RPC error on isAdmin", error)
            : failure,
      };
    }
  }

  /**
   * Whether `walletAddress` is an admin of the collateral. `null` when the answer is unknown (no
   * `isAdmin`, a failed read), which must not block a withdrawal.
   */
  async isCollateralAdmin(
    chainId: number,
    proxyAddress: string,
    walletAddress: string,
  ): Promise<boolean | null> {
    const check = await this.collateralAdminCheck(chainId, proxyAddress, walletAddress);
    if (check.type === "admin") return true;
    if (check.type === "notAdmin") return false;
    RainLogger.debug("Rain SDK: isAdmin preflight failed, skipping the check", { outcome: check.type });
    return null;
  }

  async buildEIP712Message(params: BuildEip712Params): Promise<RainEIP712Message> {
    const addresses = RainWithdrawAddresses.validated(params.addresses);
    const wallet = validateAndChecksum(params.walletAddress, "walletAddress");
    const amount = toBaseUnits(params.amount, params.decimals);
    const nonce = params.nonce ?? (await this.getLatestNonce(params.chainId, addresses.proxyAddress));
    const salt = this.generateSalt();
    const message = eip712WithdrawJson({
      chainId: params.chainId,
      verifyingContract: addresses.proxyAddress,
      salt: bytesToHex(salt),
      user: wallet,
      asset: addresses.tokenAddress,
      amount,
      recipient: addresses.recipientAddress,
      nonce,
    });
    return new RainEIP712Message(message, salt);
  }

  /** Pure ABI encoding of `withdrawAsset`; no RPC. */
  buildWithdrawTransactionData(params: BuildWithdrawDataParams): string {
    const addresses = RainWithdrawAddresses.validated(params.addresses);
    const amount = toBaseUnits(params.amount, params.decimals);
    const expiresAt = parseSignatureExpiry(params.executorSignature.expiresAt);
    const executorSalt = decodeSignatureSalt(params.executorSignature.salt);
    if (params.walletSalt.length !== 32) {
      throw new RainError.InvalidConfig(`Wallet salt must be 32 bytes, got ${params.walletSalt.length}`);
    }
    const executorSignature = hexToBytes(params.executorSignature.signature, 65);
    const walletSignature = hexToBytes(params.walletSignature, 65);
    return encodeFunctionData({
      abi: withdrawAssetAbi,
      functionName: "withdrawAsset",
      args: [
        addresses.proxyAddress as Hex,
        addresses.tokenAddress as Hex,
        amount,
        addresses.recipientAddress as Hex,
        expiresAt,
        bytesToHex(executorSalt) as Hex,
        bytesToHex(executorSignature) as Hex,
        [bytesToHex(params.walletSalt) as Hex],
        [bytesToHex(walletSignature) as Hex],
        true,
      ],
    });
  }

  buildErc20TransferData(toAddress: string, amount: bigint): string {
    requireUint256(amount, "transfer amount");
    return ERC20Calldata.transfer(validateAndChecksum(toAddress, "toAddress"), amount);
  }

  /** `MAX_UINT256` approves an unlimited allowance; `0n` revokes. */
  buildErc20ApproveData(spender: string, amount: bigint): string {
    requireUint256(amount, "approval amount");
    return ERC20Calldata.approve(validateAndChecksum(spender, "spender"), amount);
  }
}

function requireUint256(amount: bigint, label: string): void {
  if (amount < 0n || amount > MAX_UINT256) {
    throw new RainError.InvalidAmount(amount.toString(), `${label} must fit in uint256`);
  }
}

function defaultRandomBytes(length: number): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

interface Eip712WithdrawFields {
  chainId: number;
  verifyingContract: string;
  salt: string;
  user: string;
  asset: string;
  amount: bigint;
  recipient: string;
  nonce: bigint;
}

/** The `Withdraw` typed data the collateral verifies, serialized with sorted keys. */
export function eip712WithdrawJson(f: Eip712WithdrawFields): string {
  return JSON.stringify({
    domain: {
      chainId: f.chainId,
      name: "Collateral",
      salt: f.salt,
      verifyingContract: f.verifyingContract,
      version: "2",
    },
    message: {
      amount: f.amount.toString(),
      asset: f.asset,
      nonce: f.nonce.toString(),
      recipient: f.recipient,
      user: f.user,
    },
    primaryType: "Withdraw",
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "version", type: "string" },
        { name: "chainId", type: "uint256" },
        { name: "verifyingContract", type: "address" },
        { name: "salt", type: "bytes32" },
      ],
      Withdraw: [
        { name: "user", type: "address" },
        { name: "asset", type: "address" },
        { name: "amount", type: "uint256" },
        { name: "recipient", type: "address" },
        { name: "nonce", type: "uint256" },
      ],
    },
  });
}
