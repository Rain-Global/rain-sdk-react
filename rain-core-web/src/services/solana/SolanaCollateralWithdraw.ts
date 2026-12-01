import { keccak256 } from "viem";
import { RainError } from "../../core/RainError";
import { RainLogger } from "../../core/RainLogger";
import type { SolanaWithdrawComposer } from "../../core/RainSdkManager";
import {
  decodeSignatureSalt,
  parseSignatureExpiry,
  type RainAdminSignature,
} from "../../models/RainWithdraw";
import { UnsignedSolanaTransfer } from "../../models/UnsignedSolanaTransfer";
import { encodeBase58 } from "../../utils/base58";
import { decodeBase64Strict } from "../../utils/base64";
import { hexToBytes } from "../../utils/hex";
import { SolanaInstructions } from "./SolanaInstructions";
import { SolanaProgramAddress } from "./SolanaProgramAddress";
import type { SolanaRpcClient } from "./SolanaRpcClient";
import {
  concat,
  decodeKey,
  type Instruction,
  SolanaPrograms,
  SolanaTransactionBuilder,
} from "./SolanaTransactionBuilder";
import { simulate } from "./SolanaTransferComposer";

const COLLATERAL_AUTHORITY_SEED = new TextEncoder().encode("CollateralAuthority");

/**
 * Composes the withdrawal for Rain's Solana collateral program (single-signer accounts, v2.02): an
 * ed25519 instruction proving the coordinator executor signed the withdraw message, then the
 * program's withdraw instruction. Program id, coordinator, nonce and executor are read from chain.
 *
 * @internal
 */
export class SolanaCollateralWithdrawComposer implements SolanaWithdrawComposer {
  readonly #rpc: SolanaRpcClient;

  constructor(rpc: SolanaRpcClient) {
    this.#rpc = rpc;
  }

  async composeWithdraw(params: {
    chainId: number;
    ownerAddress: string;
    collateralAddress: string;
    depositAddress: string | undefined;
    mintAddress: string;
    recipientAddress: string;
    amountBaseUnits: bigint;
    adminSignature: RainAdminSignature;
    sponsoredFees: boolean;
  }): Promise<UnsignedSolanaTransfer> {
    const { chainId, ownerAddress, collateralAddress, mintAddress, recipientAddress, amountBaseUnits } =
      params;
    const ownerKey = decodeKey(ownerAddress, "owner");
    const collateralKey = decodeKey(collateralAddress, "collateral");
    if (!params.depositAddress) {
      throw new RainError.InvalidConfig("A Solana withdrawal needs the contract's depositAddress");
    }
    const depositKey = decodeKey(params.depositAddress, "deposit");
    const mintKey = decodeKey(mintAddress, "mint");
    const recipientKey = decodeKey(recipientAddress, "recipient");

    const collateralAccount = await this.#rpc.getRawAccount(chainId, collateralAddress);
    if (!collateralAccount) {
      throw new RainError.InvalidConfig(
        `No collateral account at ${collateralAddress} on chainId=${chainId}`,
      );
    }
    const programId = collateralAccount.ownerProgram;
    decodeKey(programId, "collateral program");
    const authority = await SolanaProgramAddress.findProgramAddress(
      [COLLATERAL_AUTHORITY_SEED, collateralKey],
      programId,
    );
    if (!bytesEqual(decodeKey(authority, "collateral authority"), depositKey)) {
      throw new RainError.InvalidConfig(
        `Collateral ${collateralAddress} is not held by the program behind depositAddress ${params.depositAddress}`,
      );
    }

    const collateral = SolanaCollateralAccounts.parseSingleSigner(collateralAccount.data);
    if (!collateral) {
      throw new RainError.InternalError(
        `Collateral ${collateralAddress} is not a single-signer account; only single-signer Solana collateral is supported`,
      );
    }
    if (!bytesEqual(collateral.owner, ownerKey)) {
      throw new RainError.WalletNotAuthorized(ownerAddress, collateralAddress);
    }

    const coordinatorAddress = encodeBase58(collateral.coordinator);
    const coordinatorAccount = await this.#rpc.getRawAccount(chainId, coordinatorAddress);
    if (!coordinatorAccount)
      throw new RainError.InternalError(`Coordinator account missing for ${collateralAddress}`);
    const executor = SolanaCollateralAccounts.parseCoordinatorExecutors(coordinatorAccount.data)[0];
    if (!executor) {
      throw new RainError.InternalError("Coordinator has no executors to verify the Rain signature against");
    }

    const salt = decodeSignatureSalt(params.adminSignature.salt);
    const signature = decodeBase64Strict(params.adminSignature.signature);
    if (!signature) throw new RainError.InvalidConfig("RainAdminSignature.signature is not valid base64");
    if (signature.length !== 64) {
      throw new RainError.InvalidConfig(
        `RainAdminSignature.signature must be 64 bytes on Solana, got ${signature.length}`,
      );
    }
    const expiresAtEpochSeconds = parseSignatureExpiry(params.adminSignature.expiresAt);

    const mint = await this.#rpc.getMintInfo(chainId, mintAddress);
    if (!mint) throw new RainError.TokenNotFound(mintAddress, chainId);

    const sourceAta = await SolanaProgramAddress.associatedTokenAddress(
      authority,
      mintAddress,
      mint.tokenProgramId,
    );
    const destinationAta = await SolanaProgramAddress.associatedTokenAddress(
      recipientAddress,
      mintAddress,
      mint.tokenProgramId,
    );
    const createDestination = !(await this.#rpc.accountExists(chainId, destinationAta));

    const message = SolanaWithdrawMessages.coordinatorWithdrawMessage({
      coordinator: collateral.coordinator,
      collateral: collateralKey,
      sender: ownerKey,
      receiver: recipientKey,
      asset: mintKey,
      amountBaseUnits,
      nonce: collateral.nonce,
      expiresAtEpochSeconds,
      salt,
    });

    const instructions: Instruction[] = [];
    if (createDestination) {
      instructions.push(
        SolanaInstructions.createAssociatedTokenAccountIdempotent({
          tokenProgramId: mint.tokenProgramId,
          payer: ownerAddress,
          associatedAccount: destinationAta,
          owner: recipientAddress,
          mint: mintAddress,
        }),
      );
    }
    // The program reads the verified message through the instructions sysvar, so ed25519 must directly precede the withdraw.
    instructions.push(SolanaInstructions.ed25519Verify(executor, signature, message));
    instructions.push(
      SolanaInstructions.withdrawSingleSignerCollateralAsset({
        programId,
        owner: ownerAddress,
        coordinator: coordinatorAddress,
        collateral: collateralAddress,
        collateralAuthority: authority,
        destination: recipientAddress,
        asset: mintAddress,
        collateralTokenAccount: sourceAta,
        destinationTokenAccount: destinationAta,
        tokenProgramId: mint.tokenProgramId,
        amountBaseUnits,
        expiresAtEpochSeconds,
        coordinatorSignatureSalt: salt,
      }),
    );

    const blockhash = await this.#rpc.getLatestBlockhash(chainId);
    const transaction = SolanaTransactionBuilder.buildTransactionBytes({
      feePayer: ownerAddress,
      recentBlockhash: blockhash,
      instructions,
      extraReadonlyKeys: params.sponsoredFees ? [SolanaPrograms.system] : [],
    });
    if (!params.sponsoredFees)
      await simulate(this.#rpc, chainId, transaction, "Solana withdrawal simulation failed");

    RainLogger.info("Rain SDK: composed Solana collateral withdrawal", { chainId });
    return new UnsignedSolanaTransfer(transaction, blockhash, createDestination);
  }
}

/**
 * Keccak messages for Rain's Solana collateral program: the EVM contracts' EIP-712 shape on 32-byte
 * keys. The domain `chainId` is the fixed 900 on every cluster — the deployed programs bake it in.
 */
export const SolanaWithdrawMessages = {
  coordinatorWithdrawMessage(p: {
    coordinator: Uint8Array;
    collateral: Uint8Array;
    sender: Uint8Array;
    receiver: Uint8Array;
    asset: Uint8Array;
    amountBaseUnits: bigint;
    nonce: number;
    expiresAtEpochSeconds: bigint;
    salt: Uint8Array;
  }): Uint8Array {
    const domain = keccak(
      concat([
        DOMAIN_TYPE_HASH,
        keccak(utf8("Coordinator")),
        keccak(utf8("2")),
        u64BE(900n),
        p.coordinator,
        p.salt,
      ]),
    );
    const structHash = keccak(
      concat([
        WITHDRAW_TYPE_HASH,
        p.sender,
        p.collateral,
        p.asset,
        u64BE(p.amountBaseUnits),
        p.receiver,
        u32BE(p.nonce),
        u64BE(BigInt.asUintN(64, p.expiresAtEpochSeconds)),
      ]),
    );
    return keccak(concat([Uint8Array.of(0x19, 0x01), domain, structHash]));
  },
};

/** Borsh readers for the two collateral-program accounts, per the v2.02 Anchor IDL. */
export const SolanaCollateralAccounts = {
  /** `SingleSignerCollateral`: id, coordinator, authority_bump, name, nonce, owner. `null` on a discriminator mismatch. */
  parseSingleSigner(data: Uint8Array): { coordinator: Uint8Array; nonce: number; owner: Uint8Array } | null {
    if (data.length < 8 || !bytesEqual(data.subarray(0, 8), SINGLE_SIGNER_DISCRIMINATOR)) return null;
    try {
      const reader = new BorshReader(data, 8);
      reader.pubkey();
      const coordinator = reader.pubkey();
      reader.u8();
      reader.string();
      const nonce = reader.u32();
      const owner = reader.pubkey();
      return { coordinator, nonce, owner };
    } catch {
      return null;
    }
  },

  /** `Coordinator`: id, bump, owner, collateral_creator, treasury, publishers, executors. */
  parseCoordinatorExecutors(data: Uint8Array): Uint8Array[] {
    const reader = new BorshReader(data, 8);
    reader.pubkey();
    reader.u8();
    reader.pubkey();
    reader.pubkey();
    reader.pubkey();
    const publishers = reader.u32();
    for (let i = 0; i < publishers; i++) reader.pubkey();
    const executors = reader.u32();
    const out: Uint8Array[] = [];
    for (let i = 0; i < executors; i++) out.push(reader.pubkey());
    return out;
  },
};

const SINGLE_SIGNER_DISCRIMINATOR = Uint8Array.of(19, 45, 99, 29, 196, 50, 228, 117);

const utf8 = (s: string) => new TextEncoder().encode(s);
const keccak = (data: Uint8Array) => hexToBytes(keccak256(data));

const DOMAIN_TYPE_HASH = keccak(
  utf8("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract,bytes32 salt)"),
);
const WITHDRAW_TYPE_HASH = keccak(
  utf8(
    "Withdraw(address user,address collateral,address asset,uint256 amount,address recipient,uint256 nonce,uint256 expiresAt)",
  ),
);

/** Big-endian fixed width, matching the program's reference encoder. */
function u64BE(value: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt.asUintN(64, value));
  return out;
}

function u32BE(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value >>> 0);
  return out;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

class BorshReader {
  readonly #data: Uint8Array;
  #offset: number;

  constructor(data: Uint8Array, offset: number) {
    this.#data = data;
    this.#offset = offset;
  }

  u8(): number {
    return this.#data[this.#next(1)] as number;
  }

  u32(): number {
    const start = this.#next(4);
    return new DataView(this.#data.buffer, this.#data.byteOffset).getUint32(start, true);
  }

  pubkey(): Uint8Array {
    const start = this.#next(32);
    return this.#data.slice(start, start + 32);
  }

  string(): string {
    const length = this.u32();
    if (length > this.#data.length)
      throw new RainError.InternalError(`Implausible borsh string length: ${length}`);
    const start = this.#next(length);
    return new TextDecoder().decode(this.#data.subarray(start, start + length));
  }

  #next(size: number): number {
    const start = this.#offset;
    if (size < 0 || start + size > this.#data.length) {
      throw new RainError.InternalError(`Truncated Solana account data at offset ${start}`);
    }
    this.#offset += size;
    return start;
  }
}
