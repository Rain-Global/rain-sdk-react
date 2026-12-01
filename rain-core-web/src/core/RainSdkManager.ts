import { SolanaChains } from "../constants/SolanaChains";
import type { Balance } from "../models/Balance";
import type { RainPreparedWithdrawal } from "../models/RainPreparedWithdrawal";
import { RainTokenAllowance } from "../models/RainTokenAllowance";
import type { RainTransaction } from "../models/RainTransaction";
import type {
  RainTokenApprovalResult,
  RainTokenTransferResult,
  RainTransactionParameters,
} from "../models/RainTransactionParameters";
import type { RainAdminSignature } from "../models/RainWithdraw";
import type { Token } from "../models/Token";
import type { TokenInfo } from "../models/TokenInfo";
import type { UnsignedSolanaTransfer } from "../models/UnsignedSolanaTransfer";
import type { Capability } from "../provider/Capability";
import type { ProviderId } from "../provider/ProviderId";
import {
  type EvmTransactionRequest,
  type GetTransactionsParams,
  type WalletProvider,
  WalletProviderDefaults,
} from "../provider/WalletProvider";
import type { ChainReader, MinedReceipt } from "../services/chain-reader/EvmChainReader";
import type { TokenMetadataStore } from "../services/token-store/TokenMetadataStore";
import type { TransactionBuilder } from "../services/transaction-builder/TransactionBuilder";
import { isPositiveDecimal, MAX_UINT256, toBaseUnits } from "../utils/amounts";
import { validateAndChecksum } from "../utils/hex";
import { pngDataUrl, renderQrPng, renderQrSvg } from "../utils/qr";
import type {
  ConfirmTokenAllowanceOptions,
  EstimateGasOptions,
  EstimatePreparedWithdrawalFeeOptions,
  QrCodeOptions,
  RainClient,
  SendNativeOptions,
  SendTokenOptions,
  TokenAllowanceOptions,
  TokenApprovalOptions,
  WithdrawCollateralOptions,
} from "./RainClient";
import { isRainError, RainError } from "./RainError";
import { RainLogger } from "./RainLogger";

export const APPROVAL_CONFIRMATION_ATTEMPTS = 60;
export const APPROVAL_CONFIRMATION_INTERVAL_MS = 1_000;

/** Composes a Solana collateral withdrawal for the provider to sign. */
export interface SolanaWithdrawComposer {
  composeWithdraw(params: {
    chainId: number;
    ownerAddress: string;
    collateralAddress: string;
    depositAddress: string | undefined;
    mintAddress: string;
    recipientAddress: string;
    amountBaseUnits: bigint;
    adminSignature: RainAdminSignature;
    sponsoredFees: boolean;
  }): Promise<UnsignedSolanaTransfer>;
}

export interface RainSdkManagerInit {
  walletProvider: WalletProvider;
  providerId: ProviderId;
  capabilities: ReadonlySet<Capability>;
  rpcEndpoints: Readonly<Record<number, string>>;
  tokenStore: TokenMetadataStore;
  chainReader: ChainReader;
  transactionBuilder: TransactionBuilder;
  solanaWithdrawComposer: SolanaWithdrawComposer;
  authPullChainIds?: ReadonlySet<number>;
  authPullTokenAddresses?: Readonly<Record<number, string>>;
  approvalConfirmationIntervalMs?: number;
}

/**
 * The vendor-free {@link RainClient}, bound to one resolved {@link WalletProvider}. Built by
 * `RainSdk` on resolution; not constructed by hosts.
 *
 * @internal
 */
export class RainSdkManager implements RainClient {
  readonly providerId: ProviderId;
  readonly capabilities: ReadonlySet<Capability>;
  readonly authPullChainIds: ReadonlySet<number>;
  readonly isInitialized = true;

  readonly #wallet: WalletProvider;
  readonly #chainIds: number[];
  readonly #tokenStore: TokenMetadataStore;
  readonly #chainReader: ChainReader;
  readonly #builder: TransactionBuilder;
  readonly #solana: SolanaWithdrawComposer;
  readonly #authPullTokens: Readonly<Record<number, string>>;
  readonly #confirmIntervalMs: number;

  constructor(init: RainSdkManagerInit) {
    this.#wallet = init.walletProvider;
    this.providerId = init.providerId;
    this.capabilities = init.capabilities;
    this.#chainIds = Object.keys(init.rpcEndpoints).map(Number);
    this.#tokenStore = init.tokenStore;
    this.#chainReader = init.chainReader;
    this.#builder = init.transactionBuilder;
    this.#solana = init.solanaWithdrawComposer;
    this.authPullChainIds = init.authPullChainIds ?? new Set();
    this.#authPullTokens = init.authPullTokenAddresses ?? {};
    this.#confirmIntervalMs = init.approvalConfirmationIntervalMs ?? APPROVAL_CONFIRMATION_INTERVAL_MS;
  }

  reset(): void {
    RainLogger.debug("Rain SDK: RainClient.reset() called; use RainSdk.reset() to evict resolved clients");
  }

  async registerTokens(tokens: readonly TokenInfo[]): Promise<void> {
    this.#tokenStore.register(tokens);
  }

  // Collateral

  async withdrawCollateral(options: WithdrawCollateralOptions): Promise<string> {
    return withWithdrawalErrors(async () => {
      WalletProviderDefaults.requireSendSupport(this.#wallet, options.chainId);
      if (SolanaChains.isSolana(options.chainId)) {
        const unsigned = await this.#composeSolana(
          options,
          WalletProviderDefaults.sponsorsFees(this.#wallet, options.chainId),
        );
        const signature = await WalletProviderDefaults.sendSolanaTransaction(
          this.#wallet,
          options.chainId,
          unsigned,
        );
        RainLogger.info("Rain SDK: Solana withdrawal submitted", { chainId: options.chainId });
        return signature;
      }
      const parameters = await this.#buildEvmWithdrawal(options);
      const hash = await this.#wallet.sendTransaction(request(options.chainId, parameters));
      RainLogger.info("Rain SDK: Withdrawal transaction submitted", { chainId: options.chainId });
      return hash;
    });
  }

  async prepareWithdrawal(options: WithdrawCollateralOptions): Promise<RainPreparedWithdrawal> {
    return withWithdrawalErrors(async () => {
      if (SolanaChains.isSolana(options.chainId)) {
        return { type: "solana", transfer: await this.#composeSolana(options, false) };
      }
      return { type: "evm", parameters: await this.#buildEvmWithdrawal(options) };
    });
  }

  async estimateGas(options: EstimateGasOptions): Promise<string> {
    return mapped(() =>
      this.#wallet.estimateTransactionFee({
        chainId: options.chainId,
        from: options.from,
        to: options.to,
        data: options.data,
        value: "0x0",
      }),
    );
  }

  async estimateWithdrawalFee(
    options: WithdrawCollateralOptions | EstimatePreparedWithdrawalFeeOptions,
  ): Promise<string> {
    return withWithdrawalErrors(async () => {
      if ("prepared" in options) {
        if (SolanaChains.isSolana(options.chainId) || options.prepared.type !== "evm") {
          throw new RainError.InternalError("Withdrawal fee estimation is not supported on Solana");
        }
        return this.#wallet.estimateTransactionFee(request(options.chainId, options.prepared.parameters));
      }
      validateWithdrawRequest(options);
      if (SolanaChains.isSolana(options.chainId)) {
        throw new RainError.InternalError("Withdrawal fee estimation is not supported on Solana");
      }
      const parameters = await this.#buildEvmWithdrawal(options);
      return this.#wallet.estimateTransactionFee(request(options.chainId, parameters));
    });
  }

  async #composeSolana(
    options: WithdrawCollateralOptions,
    sponsoredFees: boolean,
  ): Promise<UnsignedSolanaTransfer> {
    validateWithdrawRequest(options);
    const owner = await this.#wallet.getWalletAddress(options.chainId);
    return this.#solana.composeWithdraw({
      chainId: options.chainId,
      ownerAddress: owner,
      collateralAddress: options.addresses.proxyAddress,
      depositAddress: options.addresses.depositAddress,
      mintAddress: options.addresses.tokenAddress,
      recipientAddress: options.addresses.recipientAddress,
      amountBaseUnits: toBaseUnits(options.amount, options.decimals),
      adminSignature: options.adminSignature,
      sponsoredFees,
    });
  }

  async #buildEvmWithdrawal(options: WithdrawCollateralOptions): Promise<RainTransactionParameters> {
    validateWithdrawRequest(options);
    const walletAddress = await this.#wallet.getWalletAddress();
    const isAdmin = await this.#builder.isCollateralAdmin(
      options.chainId,
      options.addresses.proxyAddress,
      walletAddress,
    );
    if (isAdmin === false) {
      throw new RainError.WalletNotAuthorized(walletAddress, options.addresses.proxyAddress);
    }
    const eip712 = await this.#builder.buildEIP712Message({
      chainId: options.chainId,
      walletAddress,
      addresses: options.addresses,
      amount: options.amount,
      decimals: options.decimals,
      nonce: options.nonce,
    });
    const walletSignature = await this.#wallet.signTypedData(options.chainId, walletAddress, eip712.message);
    const data = this.#builder.buildWithdrawTransactionData({
      addresses: options.addresses,
      amount: options.amount,
      decimals: options.decimals,
      executorSignature: options.adminSignature,
      walletSalt: eip712.salt,
      walletSignature,
    });
    return { from: walletAddress, to: options.addresses.controllerAddress, value: "0x0", data };
  }

  // Wallet information

  async getWalletAddress(chainId?: number): Promise<string> {
    return mapped(() => this.#wallet.getWalletAddress(chainId));
  }

  generateAddressQRCode(options?: QrCodeOptions<"png">): Promise<Blob>;
  generateAddressQRCode(options: QrCodeOptions<"dataUrl" | "svg">): Promise<string>;
  async generateAddressQRCode(options: QrCodeOptions = {}): Promise<Blob | string> {
    const address = options.address ?? (await this.getWalletAddress());
    const render = {
      dimension: options.dimension ?? 256,
      backgroundColor: options.backgroundColor,
      foregroundColor: options.foregroundColor,
    };
    try {
      if (options.format === "svg") return renderQrSvg(address, render);
      const png = await renderQrPng(address, render);
      return options.format === "dataUrl"
        ? pngDataUrl(png)
        : new Blob([png as BlobPart], { type: "image/png" });
    } catch (error) {
      if (isRainError(error)) throw error;
      throw new RainError.ProviderError(error);
    }
  }

  // Balances and history

  async getBalance(chainId: number, token: Token): Promise<Balance> {
    return mapped(() => this.#wallet.getBalance(chainId, token));
  }

  async getTokenBalances(chainId: number): Promise<Balance[]> {
    return mapped(() => this.#wallet.getBalances(chainId));
  }

  async getAllBalances(): Promise<Balance[]> {
    const results = await Promise.all(
      this.#chainIds.map(async (chainId) => {
        try {
          return await this.#wallet.getBalances(chainId);
        } catch (error) {
          if (isRainError(error) && error.kind === "tokenExpired") throw error;
          RainLogger.warn("Rain SDK: getAllBalances failed for a chain", { chainId });
          return [];
        }
      }),
    );
    return results.flat();
  }

  async getTransactions(params: GetTransactionsParams): Promise<RainTransaction[]> {
    return mapped(() => this.#wallet.getTransactions(params));
  }

  // Sends

  async sendNative(options: SendNativeOptions): Promise<RainTokenTransferResult> {
    return mapped(async () => {
      const recipient = SolanaChains.isSolana(options.chainId)
        ? options.to
        : checksummedRecipient(options.to);
      const transactionHash = await this.#wallet.sendNativeToken(options.chainId, recipient, options.amount);
      return { transactionHash };
    });
  }

  async sendToken(options: SendTokenOptions): Promise<RainTokenTransferResult> {
    return mapped(async () => {
      const solana = SolanaChains.isSolana(options.chainId);
      const recipient = solana ? options.to : checksummedRecipient(options.to);
      const contractAddress = solana
        ? options.contractAddress
        : validateAndChecksum(options.contractAddress, "contractAddress");
      const decimals =
        options.decimals ?? (solana ? 0 : await this.#requireDecimals(options.chainId, contractAddress));
      const transactionHash = await this.#wallet.sendToken({
        chainId: options.chainId,
        contractAddress,
        toAddress: recipient,
        amount: options.amount,
        decimals,
      });
      return { transactionHash };
    });
  }

  /** Refuses to guess: a default 18 against a 6-decimal token would move 10^12 times the amount. */
  async #requireDecimals(chainId: number, contractAddress: string): Promise<number> {
    const decimals = await this.#tokenStore.decimals(chainId, contractAddress);
    if (decimals === null) throw new RainError.TokenNotFound(contractAddress, chainId);
    return decimals;
  }

  // Auth Pull

  async approveTokenAllowance(options: TokenApprovalOptions): Promise<RainTokenApprovalResult> {
    return mapped(async () => {
      this.#validateApproval(options);
      WalletProviderDefaults.requireSendSupport(this.#wallet, options.chainId);
      const { from, data } = await this.#buildApproval(options);
      const transactionHash = await this.#wallet.sendTransaction({
        chainId: options.chainId,
        from,
        to: options.contractAddress,
        data,
        value: "0x0",
      });
      RainLogger.info("Rain SDK: Approval transaction submitted", { chainId: options.chainId });
      return { transactionHash };
    });
  }

  async getTokenAllowance(options: TokenAllowanceOptions): Promise<RainTokenAllowance> {
    return mapped(async () => {
      this.#validateApproval(options);
      const owner = await this.#resolveOwner(options.owner);
      const rawAmount = await this.#chainReader.getErc20Allowance(
        options.chainId,
        options.contractAddress,
        owner,
        options.spender,
      );
      const decimals = await this.#requireDecimals(options.chainId, options.contractAddress);
      return RainTokenAllowance.create({
        chainId: options.chainId,
        tokenAddress: options.contractAddress,
        owner,
        spender: options.spender,
        rawAmount,
        decimals,
      });
    });
  }

  async estimateApprovalFee(options: TokenApprovalOptions): Promise<string> {
    return mapped(async () => {
      const { from, data } = await this.#buildApproval(options);
      return this.#wallet.estimateTransactionFee({
        chainId: options.chainId,
        from,
        to: options.contractAddress,
        data,
        value: "0x0",
      });
    });
  }

  async confirmTokenAllowance(options: ConfirmTokenAllowanceOptions): Promise<RainTokenAllowance> {
    return mapped(async () => {
      this.#validateApproval(options);
      const expectedRaw = await this.#approvalBaseUnits(options);
      const decimals = await this.#requireDecimals(options.chainId, options.contractAddress);
      const owner = await this.#resolveOwner(options.owner);

      let receipt: MinedReceipt | null = null;
      let lastReadFailure: unknown;

      for (let attempt = 0; attempt < APPROVAL_CONFIRMATION_ATTEMPTS; attempt++) {
        if (!receipt) {
          let mined: MinedReceipt | null = null;
          try {
            mined = await this.#chainReader.getTransactionReceipt(options.chainId, options.transactionHash);
          } catch (error) {
            if (isRainError(error) && error.kind === "invalidConfig") throw error;
            RainLogger.warn("Rain SDK: Receipt read failed; retrying", { attempt });
            lastReadFailure = error;
          }
          if (mined && !mined.succeeded) {
            throw new RainError.TransactionSimulationFailed(
              new Error(`Approval transaction reverted on-chain: ${options.transactionHash}`),
              options.transactionHash,
            );
          }
          receipt = mined;
        }

        if (receipt) {
          let rawAmount: bigint | undefined;
          try {
            rawAmount = await this.#chainReader.getErc20Allowance(
              options.chainId,
              options.contractAddress,
              owner,
              options.spender,
              receipt.blockNumber,
            );
          } catch (error) {
            RainLogger.warn("Rain SDK: Allowance read at the receipt block failed", { attempt });
            lastReadFailure = error;
          }
          if (rawAmount !== undefined) {
            const allowance = RainTokenAllowance.create({
              chainId: options.chainId,
              tokenAddress: options.contractAddress,
              owner,
              spender: options.spender,
              rawAmount,
              decimals,
            });
            verifyConfirmedAllowance(allowance, expectedRaw);
            return allowance;
          }
        }

        if (attempt < APPROVAL_CONFIRMATION_ATTEMPTS - 1) await sleep(this.#confirmIntervalMs);
      }

      if (!receipt) throw new RainError.TransactionPending(options.transactionHash);
      if (isRainError(lastReadFailure)) throw lastReadFailure;
      throw new RainError.NetworkError(
        `Approval transaction ${options.transactionHash} mined in block ${receipt.blockNumber}, but the allowance could not be read at that block before timing out`,
        lastReadFailure,
      );
    });
  }

  async #buildApproval(options: TokenApprovalOptions): Promise<{ from: string; data: string }> {
    this.#validateApproval(options);
    const from = await this.#wallet.getWalletAddress();
    const amount = await this.#approvalBaseUnits(options);
    if (amount !== 0n) await this.#requireCollateralAdmin(options.chainId, options.spender, from);
    return { from, data: this.#builder.buildErc20ApproveData(options.spender, amount) };
  }

  async #requireCollateralAdmin(chainId: number, spender: string, wallet: string): Promise<void> {
    const check = await this.#builder.collateralAdminCheck(chainId, spender, wallet);
    if (check.type === "admin") return;
    if (check.type === "notAdmin") throw new RainError.WalletNotAuthorized(wallet, spender);
    if (check.type === "failed") throw check.error;
    throw new RainError.InvalidConfig(
      `Spender ${spender} does not answer isAdmin(address) on chainId=${chainId}, so it is not a collateral contract there`,
    );
  }

  /** An omitted amount means unlimited and needs no decimals; `"0"` is a revoke. */
  async #approvalBaseUnits(options: TokenApprovalOptions): Promise<bigint> {
    if (options.amount === undefined) return MAX_UINT256;
    if (typeof options.amount === "string" && options.amount.trim().startsWith("-")) {
      throw new RainError.InvalidAmount(options.amount, "approval amount must not be negative");
    }
    const decimals = await this.#requireDecimals(options.chainId, options.contractAddress);
    return toBaseUnits(options.amount, decimals);
  }

  async #resolveOwner(owner: string | undefined): Promise<string> {
    const resolved = owner ?? (await this.#wallet.getWalletAddress());
    validateAndChecksum(resolved, "owner address");
    return resolved;
  }

  #validateApproval(options: { chainId: number; contractAddress: string; spender: string }): void {
    const { chainId, contractAddress, spender } = options;
    if (!Number.isInteger(chainId) || chainId <= 0) {
      throw new RainError.InvalidConfig(`Invalid chainId: ${chainId}. Must be a positive integer.`);
    }
    if (SolanaChains.isSolana(chainId)) {
      throw new RainError.InternalError(`Token approvals are EVM-only; chainId=${chainId} is a Solana chain`);
    }
    if (Object.keys(this.#authPullTokens).length === 0) {
      throw new RainError.InvalidConfig(
        "Auth Pull is disabled. Configure RainSdk.builder().authPullConfig(...) first.",
      );
    }
    if (!this.authPullChainIds.has(chainId)) {
      const expected = [...this.authPullChainIds].sort((a, b) => a - b).join(", ");
      throw new RainError.InvalidConfig(
        `chainId=${chainId} is not an Auth Pull chain for this client (expected one of ${expected}). Check the RainAuthPullConfig and the RPC endpoints the SDK was built with.`,
      );
    }
    validateAndChecksum(contractAddress, "token contract address");
    if (BigInt(validateAndChecksum(spender, "spender")) === 0n) {
      throw new RainError.InvalidConfig("Spender must not be the zero address");
    }
    const trusted = this.#authPullTokens[chainId];
    if (!trusted) throw new RainError.InvalidConfig(`No Auth Pull token configured for chainId=${chainId}`);
    if (contractAddress.toLowerCase() !== trusted.toLowerCase()) {
      throw new RainError.InvalidConfig(
        `Token contract does not match the configured Auth Pull token for chainId=${chainId}`,
      );
    }
  }
}

function request(chainId: number, parameters: RainTransactionParameters): EvmTransactionRequest {
  return {
    chainId,
    from: parameters.from,
    to: parameters.to,
    data: parameters.data,
    value: parameters.value,
  };
}

function validateWithdrawRequest(options: { chainId: number; amount: string; decimals: number }): void {
  if (!Number.isInteger(options.chainId) || options.chainId <= 0) {
    throw new RainError.InvalidConfig(`Invalid chainId: ${options.chainId}. Must be a positive integer.`);
  }
  if (typeof options.amount !== "string" || !isPositiveDecimal(options.amount)) {
    throw new RainError.InvalidAmount(String(options.amount), "amount must be greater than zero");
  }
  if (!Number.isInteger(options.decimals) || options.decimals < 0) {
    throw new RainError.InvalidAmount(
      options.amount,
      `decimals must be non-negative, got ${options.decimals}`,
    );
  }
}

function checksummedRecipient(to: string): string {
  try {
    return validateAndChecksum(to, "to");
  } catch {
    throw new RainError.InvalidRecipient(to, "not a valid EVM address");
  }
}

/**
 * The allowance a mined approval left, read at its block: `approve` sets the value outright, so
 * anything but the requested amount means the approval did not do what was asked.
 */
function verifyConfirmedAllowance(allowance: RainTokenAllowance, expectedRaw: bigint): void {
  const { spender, tokenAddress, rawAmount } = allowance;
  if (expectedRaw === 0n) {
    if (!allowance.isZero) {
      throw new RainError.InternalError(
        `Revoke mined but ${spender} still holds an allowance of ${rawAmount}`,
      );
    }
    return;
  }
  if (allowance.isZero) {
    throw new RainError.InternalError(
      `Approval mined but the allowance for ${spender} on ${tokenAddress} is still zero; expected ${expectedRaw}`,
    );
  }
  if (rawAmount < expectedRaw) {
    throw new RainError.InternalError(
      `Approval mined but the allowance for ${spender} on ${tokenAddress} is ${rawAmount}, below the requested ${expectedRaw}`,
    );
  }
  if (rawAmount > expectedRaw) {
    throw new RainError.InternalError(
      `Approval mined but the allowance for ${spender} on ${tokenAddress} is ${rawAmount}, above the requested ${expectedRaw}`,
    );
  }
}

async function mapped<T>(block: () => Promise<T>): Promise<T> {
  try {
    return await block();
  } catch (error) {
    throw RainError.from(error);
  }
}

/** A simulation revert on a withdrawal means the network rejected the withdrawal itself (RAIN_405). */
async function withWithdrawalErrors<T>(block: () => Promise<T>): Promise<T> {
  try {
    return await block();
  } catch (error) {
    const mapped = RainError.from(error);
    if (mapped.kind === "transactionSimulationFailed") {
      throw new RainError.WithdrawalRevertedByNetwork(
        `Withdrawal reverted by the network: ${mapped.message}`,
        mapped,
        (mapped as RainError.TransactionSimulationFailed).transactionId,
      );
    }
    throw mapped;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
