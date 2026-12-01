import { RainError } from "../core/RainError";
import type { Balance } from "../models/Balance";
import type { RainTransaction, RainTransactionOrder } from "../models/RainTransaction";
import type { Token } from "../models/Token";
import type { UnsignedSolanaTransfer } from "../models/UnsignedSolanaTransfer";
import { Capability } from "./Capability";
import type { ProviderId } from "./ProviderId";

export interface SendTokenParams {
  chainId: number;
  /** ERC-20 contract, or the SPL mint on Solana. */
  contractAddress: string;
  toAddress: string;
  /** Human amount as a decimal string. */
  amount: string;
  /**
   * The token's decimals. On Solana this is not authoritative (0 when the caller supplied none):
   * read the mint's decimals for `TransferChecked`.
   */
  decimals: number;
}

export interface GetTransactionsParams {
  chainId: number;
  limit?: number | undefined;
  offset?: number | undefined;
  order?: RainTransactionOrder | undefined;
}

export interface EvmTransactionRequest {
  chainId: number;
  from: string;
  to: string;
  /** Hex calldata, or `"0x"` for a plain transfer. */
  data: string;
  /** Wei as hex (e.g. `"0x0"`). */
  value: string;
}

/**
 * The port in Rain's ports-and-adapters split: everything core needs from a wallet. Each provider
 * package ships an adapter that implements it over its vendor SDK; hosts may implement their own and
 * register it through a {@link ProviderDescriptor}.
 *
 * Error contract: failures leave an implementation as a `RainError`, never a vendor error.
 *
 * @experimental Rain may add members in any release, with a default wherever one makes sense.
 */
export interface WalletProvider {
  /** Defaults to `"custom"`. */
  readonly id?: ProviderId;
  /** Defaults to none. */
  readonly capabilities?: ReadonlySet<Capability>;

  /** The wallet address; for a multi-family provider, the one matching `chainId`'s family. */
  getWalletAddress(chainId?: number): Promise<string>;

  /** Sends the chain's native currency. `amount` is a decimal string in whole units (ETH, SOL). */
  sendNativeToken(chainId: number, toAddress: string, amount: string): Promise<string>;

  /** Sends an ERC-20, or an SPL token on Solana. Returns the transaction hash. */
  sendToken(params: SendTokenParams): Promise<string>;

  getBalance(chainId: number, token: Token): Promise<Balance>;

  /** Every non-zero balance plus the native balance (always included). */
  getBalances(chainId: number): Promise<Balance[]>;

  getTransactions(params: GetTransactionsParams): Promise<RainTransaction[]>;

  /** Signs EIP-712 typed data; returns a `0x` hex signature. */
  signTypedData(chainId: number, walletAddress: string, typedDataJson: string): Promise<string>;

  /** Signs and broadcasts a low-level EVM transaction; returns the hash. */
  sendTransaction(request: EvmTransactionRequest): Promise<string>;

  /** The fee in the chain's native currency, as a decimal string — the real cost even when sponsored. */
  estimateTransactionFee(request: EvmTransactionRequest): Promise<string>;

  /**
   * Refuses a send on `chainId` before any work starts, throwing `ChainNotSupported` (RAIN_104).
   * Default: no-op.
   */
  requireSendSupport?(chainId: number): void;

  /** True when this provider pays the fee for sends on `chainId`. Default: the `gasSponsorship` capability. */
  sponsorsFees?(chainId: number): boolean;

  /** Signs and broadcasts a core-composed Solana transaction. Default: throws `InvalidConfig`. */
  sendSolanaTransaction?(chainId: number, unsigned: UnsignedSolanaTransfer): Promise<string>;
}

/** @internal The port's defaults, applied by core. */
export const WalletProviderDefaults = {
  id(provider: WalletProvider): ProviderId {
    return provider.id ?? "custom";
  },
  capabilities(provider: WalletProvider): ReadonlySet<Capability> {
    return provider.capabilities ?? new Set();
  },
  requireSendSupport(provider: WalletProvider, chainId: number): void {
    provider.requireSendSupport?.(chainId);
  },
  sponsorsFees(provider: WalletProvider, chainId: number): boolean {
    if (provider.sponsorsFees) return provider.sponsorsFees(chainId);
    return WalletProviderDefaults.capabilities(provider).has(Capability.gasSponsorship);
  },
  sendSolanaTransaction(
    provider: WalletProvider,
    chainId: number,
    unsigned: UnsignedSolanaTransfer,
  ): Promise<string> {
    if (!provider.sendSolanaTransaction) {
      return Promise.reject(
        new RainError.InvalidConfig(
          `Provider '${WalletProviderDefaults.id(provider)}' cannot sign Solana transactions`,
        ),
      );
    }
    return provider.sendSolanaTransaction(chainId, unsigned);
  },
};
