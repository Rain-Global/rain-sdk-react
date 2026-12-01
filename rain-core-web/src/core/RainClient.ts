import type { Balance } from "../models/Balance";
import type { RainPreparedWithdrawal } from "../models/RainPreparedWithdrawal";
import type { RainTokenAllowance } from "../models/RainTokenAllowance";
import type { RainTransaction } from "../models/RainTransaction";
import type { RainTokenApprovalResult, RainTokenTransferResult } from "../models/RainTransactionParameters";
import type { RainAdminSignature, RainWithdrawAddresses } from "../models/RainWithdraw";
import type { Token } from "../models/Token";
import type { TokenInfo } from "../models/TokenInfo";
import type { Capability } from "../provider/Capability";
import type { ProviderId } from "../provider/ProviderId";
import type { GetTransactionsParams } from "../provider/WalletProvider";

export interface WithdrawCollateralOptions {
  chainId: number;
  addresses: RainWithdrawAddresses;
  /** Decimal string in whole token units (e.g. `"100.5"`). */
  amount: string;
  /** Scales `amount` on every chain; on Solana pass the mint's real decimals. */
  decimals: number;
  adminSignature: RainAdminSignature;
  /** Omit to read the collateral's current `adminNonce()`. */
  nonce?: bigint | undefined;
}

export interface EstimatePreparedWithdrawalFeeOptions {
  chainId: number;
  prepared: RainPreparedWithdrawal;
}

export interface EstimateGasOptions {
  chainId: number;
  from: string;
  to: string;
  data: string;
}

export interface SendNativeOptions {
  chainId: number;
  to: string;
  amount: string;
}

export interface SendTokenOptions {
  chainId: number;
  /** ERC-20 contract, or the SPL mint on Solana. */
  contractAddress: string;
  to: string;
  amount: string;
  /**
   * Omit to resolve from the registry or an on-chain read. Never scales a Solana amount: the mint's
   * own decimals are read and enforced by `TransferChecked`.
   */
  decimals?: number | undefined;
}

export interface TokenApprovalOptions {
  chainId: number;
  contractAddress: string;
  /** The user's collateral contract: `proxyAddress` from Rain's contracts endpoint, for this chain. */
  spender: string;
  /** Decimal string. Omit for an unlimited allowance (recommended for Auth Pull); `"0"` revokes. */
  amount?: string | undefined;
}

export interface TokenAllowanceOptions {
  chainId: number;
  contractAddress: string;
  spender: string;
  /** Omit to read this client's own wallet, the only case that touches the wallet provider. */
  owner?: string | undefined;
}

export interface ConfirmTokenAllowanceOptions extends TokenApprovalOptions {
  transactionHash: string;
  owner?: string | undefined;
}

export type QrCodeFormat = "png" | "dataUrl" | "svg";

export interface QrCodeOptions<F extends QrCodeFormat = QrCodeFormat> {
  /** Omit to encode the wallet's own address. */
  address?: string | undefined;
  /** Width and height in pixels. Default 256. */
  dimension?: number | undefined;
  /** `"png"` (default) → `Blob`; `"dataUrl"` → PNG data URL; `"svg"` → SVG markup. */
  format?: F | undefined;
  /** CSS hex (`#rrggbb`). Default white. */
  backgroundColor?: string | undefined;
  /** CSS hex (`#rrggbb`). Default black. */
  foregroundColor?: string | undefined;
}

/**
 * The wallet-bound client resolved from `RainSdk.provider(id)` / `RainSdk.first(…)`. Every method
 * runs against the one wallet provider it was resolved for. Fees are decimal strings in the chain's
 * native currency.
 *
 * @experimental Rain may add members in any release.
 */
export interface RainClient {
  readonly providerId: ProviderId;
  readonly capabilities: ReadonlySet<Capability>;
  /** Always `true`: a client only exists once its provider resolved. */
  readonly isInitialized: boolean;
  /** Clears client-held state. Prefer `RainSdk.reset()`, which evicts resolved clients. */
  reset(): void;

  /** Executes a collateral withdrawal; returns the transaction hash (EVM) or signature (Solana). */
  withdrawCollateral(options: WithdrawCollateralOptions): Promise<string>;
  /** Builds a withdrawal without broadcasting. Still prompts the wallet to sign on EVM. */
  prepareWithdrawal(options: WithdrawCollateralOptions): Promise<RainPreparedWithdrawal>;
  estimateGas(options: EstimateGasOptions): Promise<string>;
  /**
   * The fee of a collateral withdrawal. EVM only. Given withdrawal options it builds and therefore
   * signs a withdrawal; given `{ chainId, prepared }` it quotes the prepared one with no prompt.
   */
  estimateWithdrawalFee(
    options: WithdrawCollateralOptions | EstimatePreparedWithdrawalFeeOptions,
  ): Promise<string>;

  /** The wallet address; for a Solana chain id, the Solana account. */
  getWalletAddress(chainId?: number): Promise<string>;
  generateAddressQRCode(options?: QrCodeOptions<"png">): Promise<Blob>;
  generateAddressQRCode(options: QrCodeOptions<"dataUrl" | "svg">): Promise<string>;

  getBalance(chainId: number, token: Token): Promise<Balance>;
  getTokenBalances(chainId: number): Promise<Balance[]>;
  /** Every configured chain in parallel; a failing chain contributes nothing, an expired session throws. */
  getAllBalances(): Promise<Balance[]>;
  getTransactions(params: GetTransactionsParams): Promise<RainTransaction[]>;

  sendNative(options: SendNativeOptions): Promise<RainTokenTransferResult>;
  sendToken(options: SendTokenOptions): Promise<RainTokenTransferResult>;

  /** The chains an Auth Pull approval is accepted on: the config's chains with an RPC endpoint. */
  readonly authPullChainIds: ReadonlySet<number>;
  approveTokenAllowance(options: TokenApprovalOptions): Promise<RainTokenApprovalResult>;
  getTokenAllowance(options: TokenAllowanceOptions): Promise<RainTokenAllowance>;
  estimateApprovalFee(options: TokenApprovalOptions): Promise<string>;
  /**
   * Waits for an approval to mine, then reads the allowance at its block. Throws
   * `TransactionPending` (carrying the hash) when the window lapses; resume, never re-approve.
   */
  confirmTokenAllowance(options: ConfirmTokenAllowanceOptions): Promise<RainTokenAllowance>;

  /** Validates the whole list, then stores every entry before resolving. */
  registerTokens(tokens: readonly TokenInfo[]): Promise<void>;
}
