import { RainError } from "../../core/RainError";
import { decodeBase58 } from "../../utils/base58";

export const SolanaPrograms = {
  system: "11111111111111111111111111111111",
  splToken: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  token2022: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  associatedTokenAccount: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  ed25519Verify: "Ed25519SigVerify111111111111111111111111111",
  sysvarInstructions: "Sysvar1nstructions1111111111111111111111111",

  /** The guard against treating an arbitrary account as a mint. */
  isTokenProgram(programId: string): boolean {
    return programId === SolanaPrograms.splToken || programId === SolanaPrograms.token2022;
  },

  /** SPL `TransferChecked`: tag 12, u64 LE amount, u8 decimals. The program verifies the decimals. */
  transferCheckedData(amount: bigint, decimals: number): Uint8Array {
    const data = new Uint8Array(10);
    data[0] = 12;
    writeU64LE(data, 1, amount);
    data[9] = decimals;
    return data;
  },

  createIdempotentData: Uint8Array.of(1),
} as const;

export interface AccountMeta {
  pubkey: string;
  isSigner: boolean;
  isWritable: boolean;
}

export const AccountMeta = {
  writable: (pubkey: string, signer = false): AccountMeta => ({ pubkey, isSigner: signer, isWritable: true }),
  readonly: (pubkey: string, signer = false): AccountMeta => ({
    pubkey,
    isSigner: signer,
    isWritable: false,
  }),
};

export interface Instruction {
  programId: string;
  /** Positional: programs read their accounts by index. */
  accounts: AccountMeta[];
  data: Uint8Array;
}

interface MergedAccount {
  pubkey: string;
  bytes: Uint8Array;
  isSigner: boolean;
  isWritable: boolean;
}

/**
 * Serializes unsigned legacy Solana transactions byte-identically to the native SDKs (and to
 * `@solana/web3.js` `serialize({ requireAllSignatures: false })`): compact-u16 signature count, one
 * zero-filled signature slot for the fee payer, then the message.
 *
 * @internal
 */
export const SolanaTransactionBuilder = {
  buildTransferBytes(from: string, to: string, lamports: bigint, recentBlockhash: string): Uint8Array {
    const data = new Uint8Array(12);
    writeU32LE(data, 0, 2);
    writeU64LE(data, 4, lamports);
    return SolanaTransactionBuilder.buildTransactionBytes({
      feePayer: from,
      recentBlockhash,
      instructions: [
        {
          programId: SolanaPrograms.system,
          accounts: [AccountMeta.writable(from, true), AccountMeta.writable(to)],
          data,
        },
      ],
    });
  },

  /** `createDestinationAccount` prepends an idempotent ATA creation funded by the owner. */
  buildSplTransferBytes(params: {
    owner: string;
    source: string;
    destination: string;
    destinationOwner: string;
    mint: string;
    tokenProgramId: string;
    amount: bigint;
    decimals: number;
    recentBlockhash: string;
    createDestinationAccount: boolean;
    extraReadonlyKeys?: string[];
  }): Uint8Array {
    const instructions: Instruction[] = [];
    if (params.createDestinationAccount) {
      instructions.push({
        programId: SolanaPrograms.associatedTokenAccount,
        accounts: [
          AccountMeta.writable(params.owner, true),
          AccountMeta.writable(params.destination),
          AccountMeta.readonly(params.destinationOwner),
          AccountMeta.readonly(params.mint),
          AccountMeta.readonly(SolanaPrograms.system),
          AccountMeta.readonly(params.tokenProgramId),
        ],
        data: SolanaPrograms.createIdempotentData,
      });
    }
    instructions.push({
      programId: params.tokenProgramId,
      accounts: [
        AccountMeta.writable(params.source),
        AccountMeta.readonly(params.mint),
        AccountMeta.writable(params.destination),
        AccountMeta.readonly(params.owner, true),
      ],
      data: SolanaPrograms.transferCheckedData(params.amount, params.decimals),
    });
    return SolanaTransactionBuilder.buildTransactionBytes({
      feePayer: params.owner,
      recentBlockhash: params.recentBlockhash,
      instructions,
      extraReadonlyKeys: params.extraReadonlyKeys,
    });
  },

  /**
   * Only the fee payer may sign: any other required signer is rejected. `extraReadonlyKeys` ride in
   * the key table after the programs, unreferenced (a sponsored send can require the System Program).
   */
  buildTransactionBytes(params: {
    feePayer: string;
    recentBlockhash: string;
    instructions: Instruction[];
    extraReadonlyKeys?: string[] | undefined;
  }): Uint8Array {
    const blockhash = decodeKey(params.recentBlockhash, "recentBlockhash");
    const accounts = mergedAccounts(params.feePayer, params.instructions, params.extraReadonlyKeys ?? []);
    const extraSigners = accounts.filter((a) => a.isSigner).length - 1;
    if (extraSigners !== 0) {
      throw new RainError.InvalidConfig(
        `Transaction requires ${extraSigners} signer(s) besides the fee payer`,
      );
    }
    return concat([
      compactU16(1),
      new Uint8Array(64),
      serializeMessage(accounts, blockhash, params.instructions),
    ]);
  },
};

function mergedAccounts(
  feePayer: string,
  instructions: Instruction[],
  extraReadonlyKeys: string[],
): MergedAccount[] {
  const programOrder: string[] = [];
  const programBytes = new Map<string, Uint8Array>();
  for (const ix of instructions) {
    if (!programBytes.has(ix.programId)) {
      programBytes.set(ix.programId, decodeKey(ix.programId, "program"));
      programOrder.push(ix.programId);
    }
  }
  const merged = new Map<string, MergedAccount>();
  for (const ix of instructions) {
    for (const account of ix.accounts) {
      if (account.pubkey === feePayer || programBytes.has(account.pubkey)) continue;
      const existing = merged.get(account.pubkey);
      if (existing) {
        existing.isSigner ||= account.isSigner;
        existing.isWritable ||= account.isWritable;
      } else {
        merged.set(account.pubkey, {
          pubkey: account.pubkey,
          bytes: decodeKey(account.pubkey, "account"),
          isSigner: account.isSigner,
          isWritable: account.isWritable,
        });
      }
    }
  }
  const rest = [...merged.values()];
  const payer: MergedAccount = {
    pubkey: feePayer,
    bytes: decodeKey(feePayer, "fee payer"),
    isSigner: true,
    isWritable: true,
  };
  const programs = programOrder.map((key) => ({
    pubkey: key,
    bytes: programBytes.get(key) as Uint8Array,
    isSigner: false,
    isWritable: false,
  }));
  const extras: MergedAccount[] = [];
  for (const key of extraReadonlyKeys) {
    if (key === feePayer || merged.has(key) || programBytes.has(key) || extras.some((e) => e.pubkey === key))
      continue;
    extras.push({ pubkey: key, bytes: decodeKey(key, "extra account"), isSigner: false, isWritable: false });
  }
  return [
    payer,
    ...rest.filter((a) => a.isSigner && a.isWritable),
    ...rest.filter((a) => a.isSigner && !a.isWritable),
    ...rest.filter((a) => !a.isSigner && a.isWritable),
    ...rest.filter((a) => !a.isSigner && !a.isWritable),
    ...programs,
    ...extras,
  ];
}

function serializeMessage(
  accounts: MergedAccount[],
  blockhash: Uint8Array,
  instructions: Instruction[],
): Uint8Array {
  const parts: Uint8Array[] = [
    Uint8Array.of(
      accounts.filter((a) => a.isSigner).length,
      accounts.filter((a) => a.isSigner && !a.isWritable).length,
      accounts.filter((a) => !a.isSigner && !a.isWritable).length,
    ),
    compactU16(accounts.length),
    ...accounts.map((a) => a.bytes),
    blockhash,
  ];
  const index = new Map(accounts.map((a, i) => [a.pubkey, i]));
  parts.push(compactU16(instructions.length));
  for (const ix of instructions) {
    const programIndex = index.get(ix.programId);
    if (programIndex === undefined) {
      throw new RainError.InternalError(`Program ${ix.programId} missing from the account table`);
    }
    const accountIndexes = ix.accounts.map((a) => {
      const i = index.get(a.pubkey);
      if (i === undefined)
        throw new RainError.InternalError(`Account ${a.pubkey} missing from the account table`);
      return i;
    });
    parts.push(
      Uint8Array.of(programIndex),
      compactU16(accountIndexes.length),
      Uint8Array.from(accountIndexes),
    );
    parts.push(compactU16(ix.data.length), ix.data);
  }
  return concat(parts);
}

/** A base58 Solana address decoded to its 32 bytes; throws `InternalError` otherwise. */
export function decodeKey(address: string, label: string): Uint8Array {
  let bytes: Uint8Array;
  try {
    bytes = decodeBase58(address);
  } catch {
    throw new RainError.InternalError(`Invalid Solana ${label} address: ${address}`);
  }
  if (bytes.length !== 32) {
    throw new RainError.InternalError(
      `Invalid Solana ${label} address (expected 32 bytes, got ${bytes.length}): ${address}`,
    );
  }
  return bytes;
}

/** Solana short-vec length: 7 bits per byte, MSB continues. */
export function compactU16(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new RainError.InternalError(`compact-u16 out of range: ${value}`);
  }
  const out: number[] = [];
  let remaining = value;
  for (;;) {
    const low = remaining & 0x7f;
    remaining >>= 7;
    if (remaining === 0) {
      out.push(low);
      break;
    }
    out.push(low | 0x80);
  }
  return Uint8Array.from(out);
}

export function writeU16LE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >> 8) & 0xff;
}

export function writeU32LE(target: Uint8Array, offset: number, value: number): void {
  for (let i = 0; i < 4; i++) target[offset + i] = (value >>> (8 * i)) & 0xff;
}

export function writeU64LE(target: Uint8Array, offset: number, value: bigint): void {
  let v = BigInt.asUintN(64, value);
  for (let i = 0; i < 8; i++) {
    target[offset + i] = Number(v & 0xffn);
    v >>= 8n;
  }
}

export function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}
