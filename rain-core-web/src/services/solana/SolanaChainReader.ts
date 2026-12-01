import { SolanaChains } from "../../constants/SolanaChains";
import { RainError } from "../../core/RainError";
import { RainLogger } from "../../core/RainLogger";
import { Balance } from "../../models/Balance";
import { Token } from "../../models/Token";
import type { TokenInfo } from "../../models/TokenInfo";
import { decodeBase58 } from "../../utils/base58";
import type { ChainReader, MinedReceipt } from "../chain-reader/EvmChainReader";
import { SolanaProgramAddress } from "./SolanaProgramAddress";
import type { SolanaRpcClient, SolanaTokenAccount } from "./SolanaRpcClient";
import { SolanaPrograms } from "./SolanaTransactionBuilder";

/**
 * Solana {@link ChainReader}: native SOL via `getBalance`, SPL holdings discovered from the wallet's
 * token accounts. SPL mints carry no on-chain symbol or name, so those reads return `undefined`.
 *
 * @internal
 */
export class SolanaChainReader implements ChainReader {
  readonly #rpc: SolanaRpcClient;

  constructor(rpc: SolanaRpcClient) {
    this.#rpc = rpc;
  }

  async getNativeBalance(chainId: number, walletAddress: string): Promise<bigint> {
    validate(walletAddress);
    return this.#rpc.getBalanceLamports(chainId, walletAddress);
  }

  /** Reads the wallet's ATA; decimals come from the mint. */
  async getErc20Balance(chainId: number, tokenAddress: string, walletAddress: string): Promise<bigint> {
    return (await this.#splBalance(chainId, walletAddress, tokenAddress)).rawAmount;
  }

  async getBalance(
    chainId: number,
    walletAddress: string,
    token: Token,
    tokenInfo?: TokenInfo,
  ): Promise<Balance> {
    validate(walletAddress);
    if (token.type === "native") {
      const native = SolanaChains.nativeCurrency;
      return Balance.create({
        token: Token.native,
        chainId,
        rawAmount: await this.#rpc.getBalanceLamports(chainId, walletAddress),
        decimals: native.decimals,
        symbol: native.symbol,
        name: native.name,
      });
    }
    return this.#splBalance(chainId, walletAddress, token.address, tokenInfo);
  }

  /**
   * Native SOL plus every mint the wallet holds, summed across its token accounts. `tokens` only
   * names discovered mints. Discovery is best-effort per token program.
   */
  async getBalances(
    chainId: number,
    walletAddress: string,
    tokens: readonly TokenInfo[],
  ): Promise<Balance[]> {
    const output = [await this.getBalance(chainId, walletAddress, Token.native)];
    const accounts = await this.discoverTokenAccounts(chainId, walletAddress);
    const metadata = new Map<string, TokenInfo>();
    for (const t of tokens) if (!metadata.has(t.address)) metadata.set(t.address, t);

    const totals = new Map<string, { raw: bigint; decimals: number }>();
    for (const account of accounts) {
      const entry = totals.get(account.mint);
      if (entry) entry.raw += account.rawAmount;
      else totals.set(account.mint, { raw: account.rawAmount, decimals: account.decimals });
    }
    for (const [mint, { raw, decimals }] of totals) {
      if (raw === 0n) continue;
      const info = metadata.get(mint);
      output.push(
        Balance.create({
          token: Token.contract(mint),
          chainId,
          rawAmount: raw,
          decimals,
          symbol: info?.symbol ?? undefined,
          name: info?.name ?? undefined,
        }),
      );
    }
    return output;
  }

  async discoverTokenAccounts(chainId: number, walletAddress: string): Promise<SolanaTokenAccount[]> {
    const programs = [SolanaPrograms.splToken, SolanaPrograms.token2022];
    const results = await Promise.all(
      programs.map((program) =>
        this.#rpc.getTokenAccountsByOwner(chainId, walletAddress, program).catch((error: unknown) => {
          RainLogger.warn("Rain SDK: token-account enumeration failed; omitting its holdings", {
            chainId,
            program,
            code: (error as { code?: unknown } | null)?.code,
          });
          return [] as SolanaTokenAccount[];
        }),
      ),
    );
    return results.flat();
  }

  async getDecimals(chainId: number, tokenAddress: string): Promise<number> {
    const mint = await this.#rpc.getMintInfo(chainId, tokenAddress);
    if (!mint) throw new RainError.TokenNotFound(tokenAddress, chainId);
    return mint.decimals;
  }

  async getSymbol(): Promise<string | undefined> {
    return undefined;
  }

  async getName(): Promise<string | undefined> {
    return undefined;
  }

  /** SPL delegates are per token account, not per (owner, spender): no ERC-20 allowance exists. */
  async getErc20Allowance(chainId: number): Promise<bigint> {
    throw new RainError.InternalError(`ERC-20 allowances are not supported on Solana (chainId=${chainId})`);
  }

  async getTransactionReceipt(chainId: number): Promise<MinedReceipt | null> {
    throw new RainError.InternalError(
      `EVM transaction receipts are not supported on Solana (chainId=${chainId})`,
    );
  }

  async ethCall(chainId: number): Promise<string> {
    throw new RainError.InternalError(`eth_call is not supported on Solana (chainId=${chainId})`);
  }

  async #splBalance(
    chainId: number,
    walletAddress: string,
    mint: string,
    tokenInfo?: TokenInfo,
  ): Promise<Balance> {
    const mintInfo = await this.#rpc.getMintInfo(chainId, mint);
    if (!mintInfo) throw new RainError.TokenNotFound(mint, chainId);
    const ata = await SolanaProgramAddress.associatedTokenAddress(
      walletAddress,
      mint,
      mintInfo.tokenProgramId,
    );
    const account = await this.#rpc.getTokenAccount(chainId, ata);
    return Balance.create({
      token: Token.contract(mint),
      chainId,
      rawAmount: account?.rawAmount ?? 0n,
      decimals: mintInfo.decimals,
      symbol: tokenInfo?.symbol ?? undefined,
      name: tokenInfo?.name ?? undefined,
    });
  }
}

function validate(address: string): void {
  let ok = false;
  try {
    ok = decodeBase58(address).length === 32;
  } catch {
    ok = false;
  }
  if (!ok) throw new RainError.InternalError(`Invalid Solana wallet address: ${address}`);
}
