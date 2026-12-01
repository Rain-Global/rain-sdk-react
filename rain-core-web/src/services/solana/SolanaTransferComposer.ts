import { SOL_DECIMALS } from "../../constants/SolanaChains";
import { RainError } from "../../core/RainError";
import { RainLogger } from "../../core/RainLogger";
import { UnsignedSolanaTransfer } from "../../models/UnsignedSolanaTransfer";
import { fromBaseUnits, isPositiveDecimal, toBaseUnits } from "../../utils/amounts";
import { decodeBase58 } from "../../utils/base58";
import { encodeBase64 } from "../../utils/base64";
import { SolanaProgramAddress } from "./SolanaProgramAddress";
import type { SolanaRpcClient } from "./SolanaRpcClient";
import { SolanaPrograms, SolanaTransactionBuilder } from "./SolanaTransactionBuilder";

const FEE_LAMPORTS = 5_000n;
/** Rent-exempt minimum for a 165-byte token account; gates a friendlier error ahead of the dry run. */
const TOKEN_ACCOUNT_RENT_LAMPORTS = 2_039_280n;
const U64_MAX = (1n << 64n) - 1n;

/**
 * Composes unsigned Solana transfers with every preflight the SDK requires before a provider signs:
 * address validation, mint resolution, ATA derivation and creation, balance and fee checks, and a
 * dry run. Providers only sign and broadcast, so the checks cannot drift between them.
 *
 * @internal Adapter API.
 */
export class SolanaTransferComposer {
  readonly #rpc: SolanaRpcClient;

  constructor(rpc: SolanaRpcClient) {
    this.#rpc = rpc;
  }

  /** A native SOL transfer; sub-lamport precision is rejected, not truncated. */
  async composeNative(params: {
    chainId: number;
    from: string;
    to: string;
    amount: string;
  }): Promise<UnsignedSolanaTransfer> {
    const lamports = toBaseUnits(params.amount, SOL_DECIMALS);
    const blockhash = await this.#rpc.getLatestBlockhash(params.chainId);
    const transaction = SolanaTransactionBuilder.buildTransferBytes(
      params.from,
      params.to,
      u64(lamports, params.amount),
      blockhash,
    );
    return new UnsignedSolanaTransfer(transaction, blockhash);
  }

  /**
   * An SPL transfer to a recipient wallet, creating its token account when missing (the sender pays
   * the rent). `sponsoredFees` skips the fee-lamport check and the dry run, which would false-fail a
   * zero-SOL wallet; the rent check stays, and the System Program rides as an extra read-only key.
   */
  async composeSplToken(params: {
    chainId: number;
    from: string;
    mint: string;
    to: string;
    amount: string;
    sponsoredFees?: boolean;
  }): Promise<UnsignedSolanaTransfer> {
    const { chainId, from, mint: mintAddress, to, amount } = params;
    const sponsoredFees = params.sponsoredFees ?? false;
    validateAddress(from, "sender");
    validateAddress(to, "recipient");
    validateAddress(mintAddress, "mint");
    if (from === to) throw new RainError.InvalidRecipient(to, "the recipient is this wallet");
    if (typeof amount !== "string" || !isPositiveDecimal(amount)) {
      throw new RainError.InvalidAmount(String(amount), "must be greater than zero");
    }

    const mint = await this.#rpc.getMintInfo(chainId, mintAddress);
    if (!mint) throw new RainError.TokenNotFound(mintAddress, chainId);
    const baseUnits = toBaseUnits(amount, mint.decimals);

    const recipientAccount = await this.#rpc.getAccountInfo(chainId, to);
    if (recipientAccount && SolanaPrograms.isTokenProgram(recipientAccount.ownerProgram)) {
      throw new RainError.InvalidRecipient(
        to,
        "this address belongs to a token program (a token account or a mint); pass the recipient's wallet address instead",
      );
    }

    const source = await SolanaProgramAddress.associatedTokenAddress(from, mintAddress, mint.tokenProgramId);
    const destination = await SolanaProgramAddress.associatedTokenAddress(
      to,
      mintAddress,
      mint.tokenProgramId,
    );

    const sourceAccount = await this.#rpc.getTokenAccount(chainId, source);
    if (!sourceAccount) throw new RainError.TokenAccountNotFound(from, mintAddress);
    if (sourceAccount.rawAmount < baseUnits) {
      throw new RainError.InsufficientTokenBalance(
        amount,
        fromBaseUnits(sourceAccount.rawAmount, mint.decimals),
        mintAddress,
      );
    }

    const createDestination = !(await this.#rpc.accountExists(chainId, destination));
    await requireLamportsForFees(this.#rpc, chainId, from, createDestination, sponsoredFees);

    const blockhash = await this.#rpc.getLatestBlockhash(chainId);
    const transaction = SolanaTransactionBuilder.buildSplTransferBytes({
      owner: from,
      source,
      destination,
      destinationOwner: to,
      mint: mintAddress,
      tokenProgramId: mint.tokenProgramId,
      amount: u64(baseUnits, amount),
      decimals: mint.decimals,
      recentBlockhash: blockhash,
      createDestinationAccount: createDestination,
      extraReadonlyKeys: sponsoredFees ? [SolanaPrograms.system] : [],
    });
    if (!sponsoredFees)
      await simulate(this.#rpc, chainId, transaction, "Solana transaction simulation failed");

    RainLogger.debug("Rain SDK: composed SPL transfer", {
      chainId,
      createsRecipientAccount: createDestination,
    });
    return new UnsignedSolanaTransfer(transaction, blockhash, createDestination);
  }
}

/** Solana encodes amounts as u64; a wider value is rejected, never truncated. */
function u64(baseUnits: bigint, amount: string): bigint {
  if (baseUnits > U64_MAX) {
    throw new RainError.InvalidAmount(amount, "is too large to encode — Solana amounts are 64-bit");
  }
  return baseUnits;
}

function validateAddress(value: string, label: string): void {
  let ok = false;
  try {
    ok = decodeBase58(value).length === 32;
  } catch {
    ok = false;
  }
  if (!ok) throw new RainError.InternalError(`Invalid Solana ${label} address: ${value}`);
}

/** Fee sponsorship covers the network fee only; rent for an account the transaction creates stays the sender's. */
export async function requireLamportsForFees(
  rpc: SolanaRpcClient,
  chainId: number,
  address: string,
  includeAccountRent: boolean,
  feesSponsored: boolean,
): Promise<void> {
  const required =
    (feesSponsored ? 0n : FEE_LAMPORTS) + (includeAccountRent ? TOKEN_ACCOUNT_RENT_LAMPORTS : 0n);
  if (required === 0n) return;
  const lamports = await rpc.getBalanceLamports(chainId, address);
  if (lamports < required) {
    RainLogger.warn("Rain SDK: wallet lacks SOL for this transfer", { chainId });
    throw new RainError.InsufficientFunds(
      fromBaseUnits(required, SOL_DECIMALS),
      fromBaseUnits(lamports, SOL_DECIMALS),
      "SOL",
    );
  }
}

export async function simulate(
  rpc: SolanaRpcClient,
  chainId: number,
  transaction: Uint8Array,
  fallback: string,
): Promise<void> {
  const simulation = await rpc.simulateTransaction(chainId, encodeBase64(transaction));
  if (simulation.error === undefined) return;
  RainLogger.error("Rain SDK: Solana simulation failed", { chainId, logLines: simulation.logs.length });
  throw new RainError.TransactionSimulationFailed(new RainError.InternalError(simulation.error ?? fallback));
}
