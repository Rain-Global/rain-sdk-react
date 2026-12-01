import { RainError } from "../../core/RainError";
import {
  AccountMeta,
  type Instruction,
  SolanaPrograms,
  writeU16LE,
  writeU64LE,
} from "./SolanaTransactionBuilder";

const ED25519_THIS_INSTRUCTION = 0xffff;
/** Anchor discriminator `sha256("global:withdraw_single_signer_collateral_asset")[0..8]`. */
const WITHDRAW_SINGLE_SIGNER_DISCRIMINATOR = Uint8Array.of(13, 25, 64, 83, 111, 184, 70, 241);
const U64_MAX = (1n << 64n) - 1n;

/** Instruction builders beyond a plain transfer. Account order is fixed by each program's interface. */
export const SolanaInstructions = {
  /** Creates `owner`'s ATA for `mint`, or does nothing if it exists. `payer` funds the rent. */
  createAssociatedTokenAccountIdempotent(p: {
    tokenProgramId: string;
    payer: string;
    associatedAccount: string;
    owner: string;
    mint: string;
  }): Instruction {
    return {
      programId: SolanaPrograms.associatedTokenAccount,
      accounts: [
        AccountMeta.writable(p.payer, true),
        AccountMeta.writable(p.associatedAccount),
        AccountMeta.readonly(p.owner),
        AccountMeta.readonly(p.mint),
        AccountMeta.readonly(SolanaPrograms.system),
        AccountMeta.readonly(p.tokenProgramId),
      ],
      data: SolanaPrograms.createIdempotentData,
    };
  },

  /**
   * Native ed25519 verification of one `signature` by `signer` over a 32-byte `message`: count +
   * padding, one 14-byte offsets struct pointing at this instruction, then pubkey ‖ signature ‖ message.
   */
  ed25519Verify(signer: Uint8Array, signature: Uint8Array, message: Uint8Array): Instruction {
    if (signer.length !== 32)
      throw new RainError.InternalError(`ed25519 signer must be 32 bytes, got ${signer.length}`);
    if (signature.length !== 64) {
      throw new RainError.InternalError(`ed25519 signature must be 64 bytes, got ${signature.length}`);
    }
    if (message.length !== 32)
      throw new RainError.InternalError(`ed25519 message must be 32 bytes, got ${message.length}`);
    const pubkeyOffset = 2 + 14;
    const signatureOffset = pubkeyOffset + 32;
    const messageOffset = signatureOffset + 64;
    const data = new Uint8Array(messageOffset + 32);
    data[0] = 1;
    writeU16LE(data, 2, signatureOffset);
    writeU16LE(data, 4, ED25519_THIS_INSTRUCTION);
    writeU16LE(data, 6, pubkeyOffset);
    writeU16LE(data, 8, ED25519_THIS_INSTRUCTION);
    writeU16LE(data, 10, messageOffset);
    writeU16LE(data, 12, message.length);
    writeU16LE(data, 14, ED25519_THIS_INSTRUCTION);
    data.set(signer, pubkeyOffset);
    data.set(signature, signatureOffset);
    data.set(message, messageOffset);
    return { programId: SolanaPrograms.ed25519Verify, accounts: [], data };
  },

  /** Rain collateral program (v2.02) `withdraw_single_signer_collateral_asset`, per its Anchor IDL. */
  withdrawSingleSignerCollateralAsset(p: {
    programId: string;
    owner: string;
    coordinator: string;
    collateral: string;
    collateralAuthority: string;
    destination: string;
    asset: string;
    collateralTokenAccount: string;
    destinationTokenAccount: string;
    tokenProgramId: string;
    amountBaseUnits: bigint;
    expiresAtEpochSeconds: bigint;
    coordinatorSignatureSalt: Uint8Array;
  }): Instruction {
    if (p.amountBaseUnits < 0n || p.amountBaseUnits > U64_MAX) {
      throw new RainError.InvalidAmount(
        p.amountBaseUnits.toString(),
        "withdrawal amount is out of u64 range",
      );
    }
    if (p.coordinatorSignatureSalt.length !== 32) {
      throw new RainError.InternalError(
        `Coordinator signature salt must be 32 bytes, got ${p.coordinatorSignatureSalt.length}`,
      );
    }
    const data = new Uint8Array(56);
    data.set(WITHDRAW_SINGLE_SIGNER_DISCRIMINATOR, 0);
    writeU64LE(data, 8, p.amountBaseUnits);
    writeU64LE(data, 16, p.expiresAtEpochSeconds);
    data.set(p.coordinatorSignatureSalt, 24);
    return {
      programId: p.programId,
      accounts: [
        AccountMeta.writable(p.owner, true),
        AccountMeta.readonly(p.coordinator),
        AccountMeta.writable(p.collateral),
        AccountMeta.writable(p.collateralAuthority),
        AccountMeta.writable(p.destination),
        AccountMeta.readonly(p.asset),
        AccountMeta.writable(p.collateralTokenAccount),
        AccountMeta.writable(p.destinationTokenAccount),
        AccountMeta.readonly(p.tokenProgramId),
        AccountMeta.readonly(SolanaPrograms.sysvarInstructions),
        AccountMeta.readonly(SolanaPrograms.system),
      ],
      data,
    };
  },
};
