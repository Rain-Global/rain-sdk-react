import {
  Balance,
  Capability,
  type EvmTransactionRequest,
  fromBaseUnits,
  type GetTransactionsParams,
  isRainError,
  RainError,
  type RainTransaction,
  RainTransactionCategory,
  type SendTokenParams,
  Token,
  type TokenInfo,
  toBaseUnits,
  type UnsignedSolanaTransfer,
  type WalletProvider,
} from "@rainxyz/core";
import {
  type ChainReader,
  ERC20Calldata,
  isPositiveDecimal,
  type JsonRpcClient,
  noRpcEndpointConfigured,
  RainLogger,
  type RainSolanaSupport,
  type SessionCoordinator,
  SOL_DECIMALS,
  SolanaChains,
  SolanaTransactionDecoder,
  strippingHexPrefix,
  type TokenMetadataStore,
  toQuantity,
} from "@rainxyz/core/adapter";
import type {
  TGetSendTransactionStatusResponse,
  TListEthTransactionHistoryBody,
  v1Activity,
  v1AssetBalance,
  v1EthSendTransactionIntent,
  v1SolSendTransactionIntent,
  Wallet,
} from "@turnkey/core";
import { TurnkeyBroadcastChains } from "./TurnkeyBroadcastChains";
import type { TurnkeyClientLike, TurnkeySessionInfo } from "./TurnkeyClientLike";
import { isTurnkeyAuthFailure, turnkeySendFailure } from "./TurnkeyErrorMapping";
import {
  historyFetchLimit,
  type IndexedHistoryRow,
  type IndexedHistoryTransfer,
  indexedTransaction,
  isoSeconds,
  rowEpochSeconds,
  sortAndSlice,
} from "./TurnkeyHistory";

type EthCaip2 = v1EthSendTransactionIntent["caip2"];
type EthHistoryCaip2 = TListEthTransactionHistoryBody["caip2"];
type SolCaip2 = v1SolSendTransactionIntent["caip2"];
type AccountFamily = "ethereum" | "solana";

const POLL_ATTEMPTS = 30;
const POLL_INTERVAL_MS = 1000;
const SOLANA_SIGNATURE_LOOKUP_ATTEMPTS = 8;
const PLAIN_TRANSFER_GAS = 21_000n;
const NATIVE_EVM_DECIMALS = 18;

const ADDRESS_FORMAT: Record<AccountFamily, string> = {
  ethereum: "ADDRESS_FORMAT_ETHEREUM",
  solana: "ADDRESS_FORMAT_SOLANA",
};

/** The capabilities a Turnkey-backed provider advertises; shared by descriptor and wallet. */
export function turnkeyCapabilities(sponsorGas: boolean): ReadonlySet<Capability> {
  const set = new Set<Capability>([Capability.export, Capability.multiChain]);
  if (sponsorGas) set.add(Capability.gasSponsorship);
  return set;
}

/**
 * Classifies a terminal send status: a decoded on-chain revert (EVM `revertChain`, top-level or under
 * `eth`, or Solana failure details) is `TransactionSimulationFailed`, so a sponsored withdrawal still
 * surfaces RAIN_405; any other failure is `ProviderError`. `undefined` when the send has not failed.
 */
export function sendFailure(
  status: TGetSendTransactionStatusResponse,
  fallbackMessage: string,
): RainError | undefined {
  const normalized = (status.txStatus ?? "").toUpperCase();
  const failed =
    normalized.includes("FAILED") ||
    normalized.includes("REJECTED") ||
    status.txError !== undefined ||
    status.error?.message !== undefined;
  if (!failed) return undefined;
  const cause = new Error(status.txError ?? status.error?.message ?? fallbackMessage);
  const error = status.error;
  const solana = error?.solana;
  const reverted =
    (error?.revertChain?.length ?? 0) > 0 ||
    (error?.eth?.revertChain?.length ?? 0) > 0 ||
    (solana !== undefined &&
      (solana.transactionErrorJson !== undefined ||
        solana.rpcMessage !== undefined ||
        (solana.logs?.length ?? 0) > 0));
  return reverted ? new RainError.TransactionSimulationFailed(cause) : new RainError.ProviderError(cause);
}

export interface TurnkeyAdapterDeps {
  client: TurnkeyClientLike;
  sessions: SessionCoordinator<TurnkeySessionInfo>;
  rpcEndpoints: Readonly<Record<number, string>>;
  jsonRpc: JsonRpcClient;
  chainReader: ChainReader;
  solana: RainSolanaSupport;
  tokenStore: TokenMetadataStore;
  sponsorGas: boolean;
  walletAddress?: string | undefined;
  pollIntervalMs?: number | undefined;
}

/** `WalletProvider` over `@turnkey/core`. Every failure leaves as a `RainError`. */
export class TurnkeyWalletProviderAdapter implements WalletProvider {
  readonly id = "turnkey" as const;
  readonly capabilities: ReadonlySet<Capability>;

  readonly #client: TurnkeyClientLike;
  readonly #sessions: SessionCoordinator<TurnkeySessionInfo>;
  readonly #rpcEndpoints: Readonly<Record<number, string>>;
  readonly #jsonRpc: JsonRpcClient;
  readonly #chainReader: ChainReader;
  readonly #solana: RainSolanaSupport;
  readonly #tokenStore: TokenMetadataStore;
  readonly #sponsorGas: boolean;
  readonly #walletAddress: string | undefined;
  readonly #pollIntervalMs: number;

  #cachedOrganizationId: string | undefined;
  readonly #addresses = new Map<AccountFamily, string>();
  readonly #resolutions = new Map<AccountFamily, Promise<string>>();

  constructor(deps: TurnkeyAdapterDeps) {
    this.#client = deps.client;
    this.#sessions = deps.sessions;
    this.#rpcEndpoints = deps.rpcEndpoints;
    this.#jsonRpc = deps.jsonRpc;
    this.#chainReader = deps.chainReader;
    this.#solana = deps.solana;
    this.#tokenStore = deps.tokenStore;
    this.#sponsorGas = deps.sponsorGas;
    this.#walletAddress = deps.walletAddress || undefined;
    this.#pollIntervalMs = deps.pollIntervalMs ?? POLL_INTERVAL_MS;
    this.capabilities = turnkeyCapabilities(deps.sponsorGas);
  }

  requireSendSupport(chainId: number): void {
    TurnkeyBroadcastChains.requireSendSupport(chainId);
  }

  sponsorsFees(chainId: number): boolean {
    return this.#sponsorGas && TurnkeyBroadcastChains.supportsSend(chainId);
  }

  getWalletAddress(chainId?: number): Promise<string> {
    return guard(() =>
      this.#address(chainId !== undefined && SolanaChains.isSolana(chainId) ? "solana" : "ethereum"),
    );
  }

  /** @internal The account address for a family, resolved under the live session. */
  accountAddress(family: AccountFamily): Promise<string> {
    return this.#address(family);
  }

  sendNativeToken(chainId: number, toAddress: string, amount: string): Promise<string> {
    return guard(async () => {
      this.requireSendSupport(chainId);
      if (SolanaChains.isSolana(chainId)) {
        const from = await this.#address("solana");
        const unsigned = await this.#solana.composeNativeTransfer({ chainId, from, to: toAddress, amount });
        return this.#submitSolana(chainId, from, unsigned);
      }
      const value = positiveBaseUnits(amount, this.#tokenStore.nativeCurrency(chainId).decimals);
      const from = await this.#address("ethereum");
      return this.#sendEvm({ chainId, from, to: toAddress, data: "0x", value: toQuantity(value) });
    });
  }

  sendToken(params: SendTokenParams): Promise<string> {
    return guard(async () => {
      const { chainId } = params;
      this.requireSendSupport(chainId);
      if (SolanaChains.isSolana(chainId)) {
        const from = await this.#address("solana");
        const unsigned = await this.#solana.composeSplTransfer({
          chainId,
          from,
          mint: params.contractAddress,
          to: params.toAddress,
          amount: params.amount,
          sponsoredFees: this.sponsorsFees(chainId),
        });
        return this.#submitSolana(chainId, from, unsigned);
      }
      const amount = positiveBaseUnits(params.amount, params.decimals);
      const from = await this.#address("ethereum");
      return this.#sendEvm({
        chainId,
        from,
        to: params.contractAddress,
        data: ERC20Calldata.transfer(params.toAddress, amount),
        value: "0x0",
      });
    });
  }

  sendTransaction(request: EvmTransactionRequest): Promise<string> {
    return guard(() => {
      requireEvm(request.chainId, "sendTransaction");
      this.requireSendSupport(request.chainId);
      return this.#sendEvm(request);
    });
  }

  sendSolanaTransaction(chainId: number, unsigned: UnsignedSolanaTransfer): Promise<string> {
    return guard(async () => {
      this.requireSendSupport(chainId);
      const from = await this.#address("solana");
      return this.#submitSolana(chainId, from, unsigned);
    });
  }

  signTypedData(chainId: number, walletAddress: string, typedDataJson: string): Promise<string> {
    return guard(async () => {
      requireEvm(chainId, "signTypedData");
      const signature = await this.#sessions.executeWrite((session) =>
        this.#client.httpClient.signRawPayload({
          organizationId: session.organizationId,
          signWith: walletAddress,
          payload: typedDataJson,
          encoding: "PAYLOAD_ENCODING_EIP712",
          hashFunction: "HASH_FUNCTION_NO_OP",
        }),
      );
      return ethereumSignatureHex(signature.r, signature.s, signature.v);
    });
  }

  estimateTransactionFee(request: EvmTransactionRequest): Promise<string> {
    return guard(async () => {
      requireEvm(request.chainId, "estimateTransactionFee");
      const rpcUrl = this.#rpcUrl(request.chainId);
      const gas = parseHex(
        await this.#jsonRpc.callForHexResult(rpcUrl, "eth_estimateGas", [rpcTransaction(request)]),
      );
      const price = parseHex(await this.#jsonRpc.callForHexResult(rpcUrl, "eth_gasPrice", []));
      return fromBaseUnits(gas * price, NATIVE_EVM_DECIMALS);
    });
  }

  getBalance(chainId: number, token: Token): Promise<Balance> {
    return guard(async () => {
      const walletAddress = await this.#address(SolanaChains.isSolana(chainId) ? "solana" : "ethereum");
      if (SolanaChains.isSolana(chainId)) return this.#solanaBalance(chainId, walletAddress, token);
      if (token.type === "contract") {
        const info = await this.#tokenStore.tokenInfo(chainId, token.address);
        return this.#chainReader.getBalance(chainId, walletAddress, token, info);
      }
      if (!TurnkeyBroadcastChains.balanceApiChainIds.has(chainId)) {
        return this.#chainReader.getBalance(chainId, walletAddress, Token.native);
      }
      const balances = await this.#fetchBalances(chainId, walletAddress);
      return this.#nativeBalance(chainId, balances);
    });
  }

  getBalances(chainId: number): Promise<Balance[]> {
    return guard(async () => {
      const solana = SolanaChains.isSolana(chainId);
      const walletAddress = await this.#address(solana ? "solana" : "ethereum");
      if (!solana && !TurnkeyBroadcastChains.balanceApiChainIds.has(chainId)) {
        const all = await this.#chainReader.getBalances(
          chainId,
          walletAddress,
          this.#tokenStore.registeredTokens(chainId),
        );
        return nonZero(all);
      }
      let balances: v1AssetBalance[];
      if (solana) {
        let turnkeyBalances: v1AssetBalance[] | undefined;
        try {
          turnkeyBalances = await this.#fetchBalances(chainId, walletAddress);
        } catch (error) {
          if (isTokenExpired(error)) throw error;
        }
        // Turnkey does not index every cluster; without SPL assets the node discovers them instead.
        const caip2 = this.#caip2(chainId);
        if (!turnkeyBalances?.some((b) => tokenAddressFromCaip19(b.caip19, caip2) !== undefined)) {
          return this.#solanaBalancesFromNode(chainId, walletAddress);
        }
        balances = turnkeyBalances;
      } else {
        balances = await this.#fetchBalances(chainId, walletAddress);
      }
      const caip2 = this.#caip2(chainId);
      const output: Balance[] = [this.#nativeBalance(chainId, balances)];
      for (const balance of balances) {
        const tokenAddress = tokenAddressFromCaip19(balance.caip19, caip2);
        if (!tokenAddress) continue;
        const raw = parseBigInt(balance.balance);
        if (raw <= 0n) continue;
        output.push(await this.#contractBalance(chainId, tokenAddress, raw, balance));
      }
      return output;
    });
  }

  getTransactions(params: GetTransactionsParams): Promise<RainTransaction[]> {
    return guard(async () => {
      const solana = SolanaChains.isSolana(params.chainId);
      try {
        return solana
          ? await this.#indexedSolanaTransactions(params)
          : await this.#indexedEvmTransactions(params);
      } catch (error) {
        if (isTokenExpired(error)) throw error;
        RainLogger.warn("Turnkey indexed history unavailable; falling back to activities", {
          chainId: params.chainId,
          error: error instanceof Error ? error.name : typeof error,
        });
      }
      return solana
        ? this.#solanaTransactionsFromActivities(params)
        : this.#evmTransactionsFromActivities(params);
    });
  }

  // Addresses

  async #address(family: AccountFamily): Promise<string> {
    if (family === "ethereum" && this.#walletAddress) return this.#walletAddress;
    const session = await this.#client.getSession().catch(() => undefined);
    if (session?.organizationId !== this.#cachedOrganizationId) {
      // A re-login as another user must never keep reading or sending from the previous addresses.
      this.#cachedOrganizationId = session?.organizationId;
      this.#addresses.clear();
      this.#resolutions.clear();
    }
    const cached = this.#addresses.get(family);
    if (cached) return cached;
    let resolution = this.#resolutions.get(family);
    if (!resolution) {
      resolution = this.#sessions.executeRead(async (live) => {
        const wallets = await this.#client.fetchWallets({ organizationId: live.organizationId });
        const address = accountAddress(wallets, family);
        if (!address)
          throw new RainError.WalletUnavailable("Turnkey session has no account for this chain family");
        return address;
      });
      this.#resolutions.set(family, resolution);
    }
    try {
      const address = await resolution;
      if (this.#resolutions.get(family) === resolution) {
        this.#addresses.set(family, address);
        this.#resolutions.delete(family);
      }
      return address;
    } catch (error) {
      if (this.#resolutions.get(family) === resolution) this.#resolutions.delete(family);
      throw error;
    }
  }

  // EVM sends

  async #sendEvm(request: EvmTransactionRequest): Promise<string> {
    const statusId = await this.#sessions.executeWrite(async (session) => {
      const transaction = await this.#evmSendBody(session, request);
      return this.#client
        .ethSendTransaction({ organizationId: session.organizationId, transaction })
        .catch(async (error: unknown) => {
          throw await this.#sendFailure(error);
        });
    });
    return this.#pollForTransactionHash(statusId);
  }

  async #sendFailure(error: unknown): Promise<unknown> {
    if (isTurnkeyAuthFailure(error)) {
      await this.#sessions.recoverRejectedSession(error).catch(() => undefined);
    }
    return turnkeySendFailure(error);
  }

  async #evmSendBody(
    session: TurnkeySessionInfo,
    request: EvmTransactionRequest,
  ): Promise<v1EthSendTransactionIntent> {
    const caip2 = `eip155:${request.chainId}` as EthCaip2;
    const data = request.data || "0x";
    const value = parseHex(request.value).toString();
    if (this.sponsorsFees(request.chainId)) {
      // Turnkey's Gas Station builds and pays for the outer transaction, so the account nonce and
      // self-estimated fees are the wrong values to pin; the gas-station nonce is the replay guard.
      const nonces = await this.#client.httpClient.getNonces({
        organizationId: session.organizationId,
        address: request.from,
        caip2,
        gasStationNonce: true,
      });
      return {
        from: request.from,
        to: request.to,
        caip2,
        value,
        data,
        sponsor: true,
        ...(nonces.gasStationNonce ? { gasStationNonce: nonces.gasStationNonce } : {}),
      };
    }
    const rpcUrl = this.#rpcUrl(request.chainId);
    const nonce = parseHex(
      await this.#jsonRpc.callForHexResult(rpcUrl, "eth_getTransactionCount", [request.from, "pending"]),
    );
    const estimated = parseHex(
      await this.#jsonRpc.callForHexResult(rpcUrl, "eth_estimateGas", [rpcTransaction(request)]),
    );
    const gasPrice = parseHex(await this.#jsonRpc.callForHexResult(rpcUrl, "eth_gasPrice", [])).toString();
    if (estimated === 0n && data !== "0x") {
      throw new RainError.InternalError("eth_estimateGas returned no usable gas limit for a contract call");
    }
    const gas = estimated > 0n ? estimated : PLAIN_TRANSFER_GAS;
    return {
      from: request.from,
      to: request.to,
      caip2,
      value,
      data,
      nonce: nonce.toString(),
      gasLimit: (gas + gas / 5n).toString(),
      maxFeePerGas: gasPrice,
      maxPriorityFeePerGas: gasPrice,
      sponsor: false,
    };
  }

  async #pollForTransactionHash(statusId: string): Promise<string> {
    for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt += 1) {
      const status = await this.#readStatus(statusId).catch(() => {
        // A failed read must not lose the status id: resending risks a duplicate transfer.
        throw new RainError.TransactionPending(statusId);
      });
      if (status.eth?.txHash) return status.eth.txHash;
      const failure = sendFailure(status, "Turnkey transaction submission failed");
      if (failure) throw failure;
      if (attempt + 1 < POLL_ATTEMPTS) await delay(this.#pollIntervalMs);
    }
    throw new RainError.TransactionPending(statusId);
  }

  #readStatus(statusId: string): Promise<TGetSendTransactionStatusResponse> {
    return this.#sessions.executeRead((session) =>
      this.#client.httpClient.getSendTransactionStatus({
        organizationId: session.organizationId,
        sendTransactionStatusId: statusId,
      }),
    );
  }

  // Solana sends

  async #submitSolana(chainId: number, from: string, unsigned: UnsignedSolanaTransfer): Promise<string> {
    this.requireSendSupport(chainId);
    const rpc = this.#solana.rpcClient;
    const priorSignature = await rpc.getLatestSignature(chainId, from).catch(() => undefined);
    const statusId = await this.#sessions.executeWrite((session) =>
      this.#client
        .solSendTransaction({
          organizationId: session.organizationId,
          transaction: {
            caip2: this.#caip2(chainId) as SolCaip2,
            recentBlockhash: unsigned.recentBlockhash,
            signWith: from,
            sponsor: this.sponsorsFees(chainId),
            // Turnkey documents base64 but hex-decodes this field.
            unsignedTransaction: unsigned.transactionHex,
          },
        })
        .catch(async (error: unknown) => {
          throw await this.#sendFailure(error);
        }),
    );
    const signature = await this.#pollForSolanaSignature(statusId);
    if (signature) return signature;
    // `getSignaturesForAddress` lags broadcast; only a signature newer than the baseline is this send.
    for (let attempt = 0; attempt < SOLANA_SIGNATURE_LOOKUP_ATTEMPTS; attempt += 1) {
      const latest = await rpc.getLatestSignature(chainId, from).catch(() => undefined);
      if (latest && latest !== priorSignature) return latest;
      if (attempt + 1 < SOLANA_SIGNATURE_LOOKUP_ATTEMPTS) await delay(this.#pollIntervalMs);
    }
    return statusId;
  }

  async #pollForSolanaSignature(statusId: string): Promise<string | undefined> {
    for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt += 1) {
      let status: TGetSendTransactionStatusResponse;
      try {
        status = await this.#readStatus(statusId);
      } catch {
        return undefined;
      }
      const failure = sendFailure(status, "Turnkey Solana transaction submission failed");
      if (failure) throw failure;
      if (status.solana?.signature) return status.solana.signature;
      const normalized = (status.txStatus ?? "").toUpperCase();
      if (["INCLUDED", "CONFIRMED", "FINALIZED", "MINED"].some((terminal) => normalized.includes(terminal))) {
        return undefined;
      }
      if (attempt + 1 < POLL_ATTEMPTS) await delay(this.#pollIntervalMs);
    }
    return undefined;
  }

  // Balances

  async #fetchBalances(chainId: number, address: string): Promise<v1AssetBalance[]> {
    const response = await this.#sessions.executeRead((session) =>
      this.#client.httpClient.getWalletAddressBalances({
        organizationId: session.organizationId,
        address,
        caip2: this.#caip2(chainId) as never,
      }),
    );
    return response.balances ?? [];
  }

  #nativeBalance(chainId: number, balances: readonly v1AssetBalance[]): Balance {
    const caip2 = this.#caip2(chainId);
    const asset = balances.find((b) => b.caip19?.startsWith(`${caip2}/slip44:`));
    const native = this.#tokenStore.nativeCurrency(chainId);
    return Balance.create({
      token: Token.native,
      chainId,
      rawAmount: parseBigInt(asset?.balance),
      decimals: asset?.decimals ?? native.decimals,
      symbol: native.symbol,
      name: native.name,
    });
  }

  async #contractBalance(
    chainId: number,
    tokenAddress: string,
    raw: bigint,
    asset: v1AssetBalance,
  ): Promise<Balance> {
    if (SolanaChains.isSolana(chainId)) {
      return Balance.create({
        token: Token.contract(tokenAddress),
        chainId,
        rawAmount: raw,
        decimals: asset.decimals ?? 0,
        symbol: asset.symbol,
        name: asset.name,
      });
    }
    const info = await this.#tokenStore.tokenInfo(chainId, tokenAddress);
    return Balance.create({
      token: Token.contract(tokenAddress),
      chainId,
      rawAmount: raw,
      decimals: asset.decimals ?? info.decimals,
      symbol: asset.symbol ?? info.symbol ?? undefined,
      name: asset.name ?? info.name ?? undefined,
    });
  }

  /** Turnkey first, the node as fallback: Turnkey does not index every cluster, the node always does. */
  async #solanaBalance(chainId: number, walletAddress: string, token: Token): Promise<Balance> {
    try {
      const balances = await this.#fetchBalances(chainId, walletAddress);
      if (token.type === "native") return this.#nativeBalance(chainId, balances);
      const caip2 = this.#caip2(chainId);
      const asset = balances.find((b) => tokenAddressFromCaip19(b.caip19, caip2) === token.address);
      if (asset) return this.#contractBalance(chainId, token.address, parseBigInt(asset.balance), asset);
    } catch (error) {
      if (isTokenExpired(error)) throw error;
    }
    return this.#solana.getBalance(
      chainId,
      walletAddress,
      token,
      this.#registeredSolanaToken(chainId, token),
    );
  }

  async #solanaBalancesFromNode(chainId: number, walletAddress: string): Promise<Balance[]> {
    const all = await this.#solana.getBalances(
      chainId,
      walletAddress,
      this.#tokenStore.registeredTokens(chainId),
    );
    return nonZero(all);
  }

  #registeredSolanaToken(chainId: number, token: Token): TokenInfo | undefined {
    if (token.type !== "contract") return undefined;
    return this.#tokenStore.registeredTokens(chainId).find((t) => t.address === token.address);
  }

  // History

  async #indexedEvmTransactions(params: GetTransactionsParams): Promise<RainTransaction[]> {
    const { chainId } = params;
    const walletAddress = await this.#address("ethereum");
    const caip2 = this.#caip2(chainId);
    const response = await this.#sessions.executeRead((session) =>
      this.#client.httpClient.listEthTransactionHistory({
        organizationId: session.organizationId,
        address: walletAddress,
        caip2: caip2 as EthHistoryCaip2,
        paginationOptions: { limit: String(historyFetchLimit(params.limit, params.offset)) },
      }),
    );
    const rows = (response.transactions ?? []).map((tx) => {
      const row: IndexedHistoryRow = {
        hash: tx.transactionHash,
        block: tx.block,
        status: tx.status,
        txFrom: tx.from,
        txTo: tx.to,
        transfer: tx.transfers?.[0] as IndexedHistoryTransfer | undefined,
        sponsored: tx.turnkey?.sponsored,
      };
      return [
        rowEpochSeconds(tx.block?.timestamp),
        indexedTransaction(chainId, caip2, walletAddress, row),
      ] as const;
    });
    return sortAndSlice(rows, params.limit, params.offset, params.order);
  }

  async #indexedSolanaTransactions(params: GetTransactionsParams): Promise<RainTransaction[]> {
    const { chainId } = params;
    const walletAddress = await this.#address("solana");
    const caip2 = this.#caip2(chainId);
    const response = await this.#sessions.executeRead((session) =>
      this.#client.httpClient.listSolTransactionHistory({
        organizationId: session.organizationId,
        address: walletAddress,
        caip2: caip2 as never,
        paginationOptions: { limit: String(historyFetchLimit(params.limit, params.offset)) },
      }),
    );
    const rows = (response.transactions ?? []).map((tx) => {
      const row: IndexedHistoryRow = {
        hash: tx.signature,
        block: tx.block,
        status: tx.status,
        txFrom: tx.feePayer,
        transfer: tx.transfers?.[0] as IndexedHistoryTransfer | undefined,
        sponsored: tx.turnkey?.sponsored,
      };
      return [
        rowEpochSeconds(tx.block?.timestamp),
        indexedTransaction(chainId, caip2, walletAddress, row),
      ] as const;
    });
    return sortAndSlice(rows, params.limit, params.offset, params.order);
  }

  async #activities(type: string, params: GetTransactionsParams): Promise<v1Activity[]> {
    const response = await this.#sessions.executeRead((session) =>
      this.#client.httpClient.getActivities({
        organizationId: session.organizationId,
        filterByType: [type as never],
        paginationOptions: { limit: String(historyFetchLimit(params.limit, params.offset)) },
      }),
    );
    return response.activities ?? [];
  }

  /** Activity-log history: only what this wallet sent through Turnkey, no receives. */
  async #evmTransactionsFromActivities(params: GetTransactionsParams): Promise<RainTransaction[]> {
    const { chainId } = params;
    const activities = await this.#activities("ACTIVITY_TYPE_ETH_SEND_TRANSACTION", params);
    const drafts = activities.flatMap((activity) => {
      const intent = activity.intent?.ethSendTransactionIntent;
      if (!intent || chainIdFromCaip2(intent.caip2) !== chainId) return [];
      return [[activityEpochSeconds(activity), { activity, intent }] as const];
    });
    const sliced = sortAndSlice(drafts, params.limit, params.offset, params.order);
    const transactions: RainTransaction[] = [];
    for (const { activity, intent } of sliced) {
      const statusId = activity.result?.ethSendTransactionResult?.sendTransactionStatusId;
      const hash = statusId
        ? await this.#readStatus(statusId).then(
            (s) => s.eth?.txHash,
            () => undefined,
          )
        : undefined;
      const isContractCall = !!intent.data && intent.data !== "0x";
      const rawValue = intent.value;
      transactions.push({
        hash: hash ?? activity.id,
        uniqueId: activity.id,
        timestamp: isoSeconds(activityEpochSeconds(activity)),
        from: intent.from,
        to: intent.to,
        value:
          rawValue && /^\d+$/.test(rawValue) ? fromBaseUnits(BigInt(rawValue), NATIVE_EVM_DECIMALS) : "0",
        tokenAddress: isContractCall ? intent.to : undefined,
        rawValue,
        decimals: NATIVE_EVM_DECIMALS,
        category: RainTransactionCategory.external,
        chainId,
      });
    }
    return transactions;
  }

  async #solanaTransactionsFromActivities(params: GetTransactionsParams): Promise<RainTransaction[]> {
    const { chainId } = params;
    const caip2 = this.#caip2(chainId);
    const activities = await this.#activities("ACTIVITY_TYPE_SOL_SEND_TRANSACTION", params);
    const drafts = activities.flatMap((activity) => {
      const intent = activity.intent?.solSendTransactionIntent;
      if (!intent || intent.caip2 !== caip2) return [];
      return [[activityEpochSeconds(activity), { activity, intent }] as const];
    });
    const sliced = sortAndSlice(drafts, params.limit, params.offset, params.order);
    const transactions: RainTransaction[] = [];
    for (const { activity, intent } of sliced) {
      transactions.push(
        await this.#solanaActivityTransaction(chainId, activity, intent.signWith, intent.unsignedTransaction),
      );
    }
    return transactions;
  }

  async #solanaActivityTransaction(
    chainId: number,
    activity: v1Activity,
    from: string,
    unsignedTransaction: string,
  ): Promise<RainTransaction> {
    const statusId = activity.result?.solSendTransactionResult?.sendTransactionStatusId;
    const base = {
      hash: statusId ?? activity.id,
      uniqueId: activity.id,
      timestamp: isoSeconds(activityEpochSeconds(activity)),
      from,
      chainId,
    };
    const transfer = SolanaTransactionDecoder.decodeTransfer(unsignedTransaction);
    if (transfer) {
      return {
        ...base,
        to: transfer.to,
        value: fromBaseUnits(transfer.lamports, SOL_DECIMALS),
        asset: SolanaChains.nativeCurrency.symbol,
        category: RainTransactionCategory.external,
      };
    }
    const token = SolanaTransactionDecoder.decodeTokenTransfer(unsignedTransaction);
    if (!token)
      return {
        ...base,
        asset: SolanaChains.nativeCurrency.symbol,
        category: RainTransactionCategory.external,
      };
    const rpc = this.#solana.rpcClient;
    let decimals = token.decimals;
    if (decimals === undefined && token.mint) {
      decimals = await rpc.getMintInfo(chainId, token.mint).then(
        (m) => m?.decimals,
        () => undefined,
      );
    }
    let to = token.destinationOwner;
    if (!to) {
      const account = await rpc.getTokenAccount(chainId, token.destination).catch(() => null);
      to = account?.owner ? account.owner : token.destination;
    }
    return {
      ...base,
      to,
      value: decimals === undefined ? undefined : fromBaseUnits(token.rawAmount, decimals),
      asset: token.mint
        ? (this.#tokenStore.registeredTokens(chainId).find((t) => t.address === token.mint)?.symbol ??
          undefined)
        : undefined,
      tokenAddress: token.mint,
      rawValue: token.rawAmount.toString(),
      decimals,
      category: RainTransactionCategory.token,
      metadata: { sourceTokenAccount: token.source, destinationTokenAccount: token.destination },
    };
  }

  // Helpers

  #caip2(chainId: number): string {
    return SolanaChains.caip2(chainId) ?? `eip155:${chainId}`;
  }

  #rpcUrl(chainId: number): string {
    const url = this.#rpcEndpoints[chainId];
    if (!url) throw noRpcEndpointConfigured(chainId);
    return url;
  }
}

async function guard<T>(block: () => T | Promise<T>): Promise<T> {
  try {
    return await block();
  } catch (error) {
    throw RainError.from(error);
  }
}

function isTokenExpired(error: unknown): boolean {
  return isRainError(error) && error.kind === "tokenExpired";
}

function requireEvm(chainId: number, operation: string): void {
  if (!SolanaChains.isSolana(chainId)) return;
  throw new RainError.InvalidConfig(
    `Turnkey provider does not support ${operation} on Solana; use sendNative or sendToken for Solana transfers`,
  );
}

function positiveBaseUnits(amount: string, decimals: number): bigint {
  const value = toBaseUnits(amount, decimals);
  if (!isPositiveDecimal(amount))
    throw new RainError.InvalidAmount(amount, "amount must be greater than zero");
  return value;
}

function accountAddress(wallets: readonly Wallet[], family: AccountFamily): string | undefined {
  for (const wallet of wallets) {
    if ((wallet as { source?: string }).source === "connected") continue;
    const account = wallet.accounts.find((a) => a.addressFormat === ADDRESS_FORMAT[family]);
    if (account?.address) return account.address;
  }
  return undefined;
}

function rpcTransaction(request: EvmTransactionRequest): Record<string, string> {
  const transaction: Record<string, string> = { from: request.from, to: request.to, value: request.value };
  if (request.data && request.data !== "0x") transaction.data = request.data;
  return transaction;
}

function parseHex(hex: string | undefined): bigint {
  const digits = strippingHexPrefix(hex ?? "");
  if (!/^[0-9a-fA-F]+$/.test(digits)) return 0n;
  return BigInt(`0x${digits}`);
}

function parseBigInt(value: string | undefined): bigint {
  return value && /^\d+$/.test(value) ? BigInt(value) : 0n;
}

function nonZero(balances: readonly Balance[]): Balance[] {
  return balances.filter((b) => b.token.type === "native" || b.rawAmount > 0n);
}

/** The token address in a CAIP-19 under `caip2`: `erc20` on EVM, `token` for SPL. */
function tokenAddressFromCaip19(caip19: string | undefined, caip2: string): string | undefined {
  if (!caip19) return undefined;
  const prefix = [`${caip2}/erc20:`, `${caip2}/token:`].find((p) => caip19.startsWith(p));
  if (!prefix) return undefined;
  const address = caip19.slice(prefix.length);
  return address || undefined;
}

function chainIdFromCaip2(caip2: string): number {
  const id = Number(caip2.split(":").pop());
  return Number.isInteger(id) ? id : 0;
}

function activityEpochSeconds(activity: v1Activity): number {
  const seconds = Number(activity.createdAt?.seconds ?? 0);
  const nanos = Number(activity.createdAt?.nanos ?? 0);
  return (Number.isFinite(seconds) ? seconds : 0) + (Number.isFinite(nanos) ? nanos / 1e9 : 0);
}

function ethereumSignatureHex(r: string, s: string, v: string): string {
  return `0x${hexComponent(r)}${hexComponent(s)}${recoveryId(v).toString(16).padStart(2, "0")}`;
}

function hexComponent(value: string): string {
  const clean = strippingHexPrefix(value.toLowerCase());
  return clean.length >= 64 ? clean.slice(-64) : clean.padStart(64, "0");
}

function recoveryId(value: string): number {
  const clean = value.toLowerCase();
  let parsed = clean.startsWith("0x") ? Number.parseInt(clean.slice(2), 16) : Number(clean);
  if (Number.isNaN(parsed)) parsed = Number.parseInt(clean, 16);
  if (Number.isNaN(parsed)) return 27;
  return parsed >= 27 ? parsed : parsed + 27;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
