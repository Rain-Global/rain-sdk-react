import { noRpcEndpointConfigured, RainError } from "../../core/RainError";
import { RainLogger } from "../../core/RainLogger";
import { decodeBase64Strict } from "../../utils/base64";
import type { JsonRpcClient } from "../chain-reader/JsonRpcClient";
import { SolanaPrograms } from "./SolanaTransactionBuilder";

export interface SolanaAccountInfo {
  /** The owning program; the System Program for a plain wallet. */
  ownerProgram: string;
  /** `jsonParsed` type, e.g. `mint` or `account`; `undefined` when the cluster cannot parse it. */
  parsedType: string | undefined;
  parsedInfo: Record<string, unknown> | undefined;
}

export interface SolanaMintInfo {
  address: string;
  decimals: number;
  /** Classic SPL Token or Token-2022; the two derive different token accounts. */
  tokenProgramId: string;
}

export interface SolanaTokenAccount {
  address: string;
  mint: string;
  owner: string;
  rawAmount: bigint;
  decimals: number;
}

export interface SolanaSimulation {
  error: string | undefined;
  logs: string[];
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Solana JSON-RPC over the shared {@link JsonRpcClient}: balances, blockhash, accounts, mint and
 * token-account reads, simulation and signature lookup.
 *
 * @internal Adapter API.
 */
export class SolanaRpcClient {
  readonly #rpc: JsonRpcClient;
  readonly #rpcEndpoints: Readonly<Record<number, string>>;

  constructor(rpcEndpoints: Readonly<Record<number, string>>, rpc: JsonRpcClient) {
    this.#rpcEndpoints = rpcEndpoints;
    this.#rpc = rpc;
  }

  async getBalanceLamports(chainId: number, address: string): Promise<bigint> {
    const result = await this.#call(chainId, "getBalance", [address]);
    const value = isObj(result) ? result.value : undefined;
    if (typeof value !== "number" && typeof value !== "string") {
      throw new RainError.InternalError(`Unexpected getBalance response for ${address}`);
    }
    return BigInt(value);
  }

  /** Read at `finalized`. A blockhash lasts 60–90 s, so fetch one per send. */
  async getLatestBlockhash(chainId: number): Promise<string> {
    const result = await this.#call(chainId, "getLatestBlockhash", [{ commitment: "finalized" }]);
    const blockhash = isObj(result) && isObj(result.value) ? result.value.blockhash : undefined;
    if (typeof blockhash !== "string" || !blockhash) {
      throw new RainError.InternalError("Unexpected getLatestBlockhash response");
    }
    return blockhash;
  }

  /** `null` when no account exists. Read at `confirmed` so a just-created account is visible. */
  async getAccountInfo(chainId: number, address: string): Promise<SolanaAccountInfo | null> {
    const result = await this.#call(chainId, "getAccountInfo", [
      address,
      { encoding: "jsonParsed", commitment: "confirmed" },
    ]);
    if (!isObj(result))
      throw new RainError.InternalError(`Unexpected getAccountInfo response for ${address}`);
    const value = result.value;
    if (!isObj(value)) return null;
    const parsed = isObj(value.data) && isObj(value.data.parsed) ? value.data.parsed : undefined;
    const type = parsed && typeof parsed.type === "string" && parsed.type ? parsed.type : undefined;
    return {
      ownerProgram: typeof value.owner === "string" ? value.owner : "",
      parsedType: type,
      parsedInfo: parsed && isObj(parsed.info) ? parsed.info : undefined,
    };
  }

  async accountExists(chainId: number, address: string): Promise<boolean> {
    return (await this.getAccountInfo(chainId, address)) !== null;
  }

  /** The owning program plus undecoded bytes, for accounts the cluster cannot parse. */
  async getRawAccount(
    chainId: number,
    address: string,
  ): Promise<{ ownerProgram: string; data: Uint8Array } | null> {
    const result = await this.#call(chainId, "getAccountInfo", [
      address,
      { encoding: "base64", commitment: "confirmed" },
    ]);
    if (!isObj(result))
      throw new RainError.InternalError(`Unexpected getAccountInfo response for ${address}`);
    const value = result.value;
    if (!isObj(value)) return null;
    const base64 = Array.isArray(value.data) && typeof value.data[0] === "string" ? value.data[0] : "";
    const data = base64 === "" ? new Uint8Array() : decodeBase64Strict(base64);
    if (!data) throw new RainError.InternalError(`Undecodable account data for ${address}`);
    return { ownerProgram: typeof value.owner === "string" ? value.owner : "", data };
  }

  /** `null` when `mint` is not an SPL mint on this cluster. */
  async getMintInfo(chainId: number, mint: string): Promise<SolanaMintInfo | null> {
    const account = await this.getAccountInfo(chainId, mint);
    if (!account) return null;
    if (!SolanaPrograms.isTokenProgram(account.ownerProgram) || account.parsedType !== "mint") return null;
    const decimals = account.parsedInfo?.decimals;
    if (typeof decimals !== "number" || !Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
      throw new RainError.InternalError(`Mint ${mint} returned no usable decimals`);
    }
    return { address: mint, decimals, tokenProgramId: account.ownerProgram };
  }

  async getTokenAccount(chainId: number, address: string): Promise<SolanaTokenAccount | null> {
    const account = await this.getAccountInfo(chainId, address);
    if (!account) return null;
    if (
      !SolanaPrograms.isTokenProgram(account.ownerProgram) ||
      account.parsedType !== "account" ||
      !account.parsedInfo
    ) {
      return null;
    }
    const parsed = parseTokenAccount(address, account.parsedInfo);
    if (!parsed) throw new RainError.InternalError(`Token account ${address} returned no tokenAmount`);
    return parsed;
  }

  /** Every token account `owner` holds under `tokenProgram`: how SPL holdings are discovered. */
  async getTokenAccountsByOwner(
    chainId: number,
    owner: string,
    tokenProgram: string,
  ): Promise<SolanaTokenAccount[]> {
    const result = await this.#call(chainId, "getTokenAccountsByOwner", [
      owner,
      { programId: tokenProgram },
      { encoding: "jsonParsed", commitment: "confirmed" },
    ]);
    const rows = isObj(result) ? result.value : undefined;
    if (!Array.isArray(rows)) {
      throw new RainError.InternalError(`Unexpected getTokenAccountsByOwner response for ${owner}`);
    }
    const out: SolanaTokenAccount[] = [];
    for (const row of rows) {
      if (!isObj(row) || typeof row.pubkey !== "string") continue;
      const data = isObj(row.account) && isObj(row.account.data) ? row.account.data : undefined;
      const info = data && isObj(data.parsed) && isObj(data.parsed.info) ? data.parsed.info : undefined;
      if (!info) continue;
      const parsed = parseTokenAccount(row.pubkey, info);
      if (parsed) out.push(parsed);
      else RainLogger.warn("Rain SDK: skipping malformed token account", { address: row.pubkey });
    }
    return out;
  }

  /** Dry-runs an unsigned transaction: signature verification off, blockhash replaced. */
  async simulateTransaction(chainId: number, base64Transaction: string): Promise<SolanaSimulation> {
    const result = await this.#call(chainId, "simulateTransaction", [
      base64Transaction,
      { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" },
    ]);
    const value = isObj(result) ? result.value : undefined;
    if (!isObj(value)) throw new RainError.InternalError("Unexpected simulateTransaction response");
    const error = value.err === null || value.err === undefined ? undefined : JSON.stringify(value.err);
    const logs = Array.isArray(value.logs)
      ? value.logs.filter((l): l is string => typeof l === "string" && l !== "")
      : [];
    return { error, logs };
  }

  /** The most recent signature involving `address`, or `null`. */
  async getLatestSignature(chainId: number, address: string): Promise<string | null> {
    const result = await this.#call(chainId, "getSignaturesForAddress", [address, { limit: 1 }]);
    if (!Array.isArray(result)) {
      throw new RainError.InternalError(`Unexpected getSignaturesForAddress response for ${address}`);
    }
    const first = result[0];
    return isObj(first) && typeof first.signature === "string" && first.signature ? first.signature : null;
  }

  /** Sends a signed, base64-encoded transaction; returns its signature. */
  async sendTransaction(chainId: number, base64Transaction: string): Promise<string> {
    const result = await this.#call(chainId, "sendTransaction", [
      base64Transaction,
      { encoding: "base64", preflightCommitment: "confirmed" },
    ]);
    if (typeof result !== "string") throw new RainError.InternalError("Unexpected sendTransaction response");
    return result;
  }

  async #call(chainId: number, method: string, params: unknown[]): Promise<unknown> {
    const url = this.#rpcEndpoints[chainId];
    if (!url) throw noRpcEndpointConfigured(chainId);
    return this.#rpc.call(url, method, params);
  }
}

function parseTokenAccount(address: string, info: Obj): SolanaTokenAccount | null {
  const tokenAmount = info.tokenAmount;
  if (!isObj(tokenAmount) || typeof tokenAmount.amount !== "string" || !/^\d+$/.test(tokenAmount.amount))
    return null;
  const decimals = tokenAmount.decimals;
  if (typeof decimals !== "number" || !Number.isInteger(decimals) || decimals < 0) return null;
  return {
    address,
    mint: typeof info.mint === "string" ? info.mint : "",
    owner: typeof info.owner === "string" ? info.owner : "",
    rawAmount: BigInt(tokenAmount.amount),
    decimals,
  };
}
