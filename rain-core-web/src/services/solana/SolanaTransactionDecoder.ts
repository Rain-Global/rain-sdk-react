import { encodeBase58 } from "../../utils/base58";
import { decodeBase64Strict } from "../../utils/base64";
import { SolanaPrograms } from "./SolanaTransactionBuilder";

export interface DecodedSolanaTransfer {
  from: string;
  to: string;
  lamports: bigint;
}

/**
 * An SPL transfer recovered from an unsigned transaction. `destination` is a token account;
 * `destinationOwner` is known only when the same transaction creates that account. `mint` and
 * `decimals` are absent for the bare `Transfer` instruction.
 */
export interface DecodedSolanaTokenTransfer {
  owner: string;
  source: string;
  destination: string;
  destinationOwner: string | undefined;
  mint: string | undefined;
  rawAmount: bigint;
  decimals: number | undefined;
}

interface DecodedInstruction {
  programIdIndex: number;
  accountIndices: number[];
  data: Uint8Array;
}

interface DecodedMessage {
  accounts: string[];
  instructions: DecodedInstruction[];
}

const TOKEN_TRANSFER = 3;
const TOKEN_TRANSFER_CHECKED = 12;
const ATA_CREATE_TAGS = new Set([0, 1]);

/**
 * Decodes the unsigned legacy transactions the SDK builds. Turnkey's `sol_send_transaction` keeps
 * only the unsigned blob, so history recovers recipient and amount from it. Input is hex, or base64
 * as a fallback; every function returns `undefined` rather than throwing.
 *
 * @internal Adapter API.
 */
export const SolanaTransactionDecoder = {
  decodeTransfer(unsignedTransaction: string): DecodedSolanaTransfer | undefined {
    const message = decodeMessage(unsignedTransaction);
    if (!message) return undefined;
    for (const ix of message.instructions) {
      if (programId(message, ix) !== SolanaPrograms.system || ix.data.length < 12) continue;
      if (view(ix.data).getUint32(0, true) !== 2) continue;
      const from = account(message, ix, 0);
      const to = account(message, ix, 1);
      if (!from || !to) return undefined;
      return { from, to, lamports: view(ix.data).getBigUint64(4, true) };
    }
    return undefined;
  },

  decodeTokenTransfer(unsignedTransaction: string): DecodedSolanaTokenTransfer | undefined {
    const message = decodeMessage(unsignedTransaction);
    if (!message) return undefined;
    for (const ix of message.instructions) {
      const program = programId(message, ix);
      const tag = ix.data[0];
      if (!program || !SolanaPrograms.isTokenProgram(program) || tag === undefined) continue;
      const checked = tag === TOKEN_TRANSFER_CHECKED;
      if (!checked && tag !== TOKEN_TRANSFER) continue;
      if (ix.data.length < (checked ? 10 : 9)) continue;
      const source = account(message, ix, 0);
      const destination = account(message, ix, checked ? 2 : 1);
      const owner = account(message, ix, checked ? 3 : 2);
      if (!source || !destination || !owner) continue;
      return {
        owner,
        source,
        destination,
        destinationOwner: ataOwner(message, destination),
        mint: checked ? account(message, ix, 1) : undefined,
        rawAmount: view(ix.data).getBigUint64(1, true),
        decimals: checked ? ix.data[9] : undefined,
      };
    }
    return undefined;
  },
};

function ataOwner(message: DecodedMessage, tokenAccount: string): string | undefined {
  for (const ix of message.instructions) {
    const tag = ix.data[0];
    if (programId(message, ix) !== SolanaPrograms.associatedTokenAccount) continue;
    if (tag === undefined || !ATA_CREATE_TAGS.has(tag)) continue;
    if (account(message, ix, 1) !== tokenAccount) continue;
    return account(message, ix, 2);
  }
  return undefined;
}

const view = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength);

function programId(message: DecodedMessage, ix: DecodedInstruction): string | undefined {
  return message.accounts[ix.programIdIndex];
}

function account(message: DecodedMessage, ix: DecodedInstruction, position: number): string | undefined {
  const index = ix.accountIndices[position];
  return index === undefined ? undefined : message.accounts[index];
}

function toBytes(value: string): Uint8Array | undefined {
  const clean = value.startsWith("0x") || value.startsWith("0X") ? value.slice(2) : value;
  if (clean.length > 0 && clean.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(clean)) {
    const out = new Uint8Array(clean.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    return out;
  }
  const decoded = decodeBase64Strict(value);
  return decoded && decoded.length > 0 ? decoded : undefined;
}

function decodeMessage(unsignedTransaction: string): DecodedMessage | undefined {
  const bytes = toBytes(unsignedTransaction);
  if (!bytes) return undefined;
  try {
    return parse(bytes);
  } catch {
    return undefined;
  }
}

function parse(bytes: Uint8Array): DecodedMessage {
  let pos = 0;
  const take = (n: number): Uint8Array => {
    if (pos + n > bytes.length) throw new Error("Unexpected end of transaction");
    const out = bytes.subarray(pos, pos + n);
    pos += n;
    return out;
  };
  const byte = (): number => take(1)[0] as number;
  const compactU16 = (): number => {
    let result = 0;
    let shift = 0;
    for (;;) {
      const b = byte();
      result |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result;
      shift += 7;
      if (shift > 14) throw new Error("compact-u16 overflow");
    }
  };

  take(compactU16() * 64);
  take(3);
  const accountCount = compactU16();
  const accounts: string[] = [];
  for (let i = 0; i < accountCount; i++) accounts.push(encodeBase58(take(32)));
  take(32);
  const instructionCount = compactU16();
  const instructions: DecodedInstruction[] = [];
  for (let i = 0; i < instructionCount; i++) {
    const programIdIndex = byte();
    const indexCount = compactU16();
    const accountIndices: number[] = [];
    for (let j = 0; j < indexCount; j++) accountIndices.push(byte());
    const data = take(compactU16()).slice();
    instructions.push({ programIdIndex, accountIndices, data });
  }
  return { accounts, instructions };
}
