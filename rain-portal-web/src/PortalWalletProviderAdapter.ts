import {
  Balance,
  Capability,
  type EvmTransactionRequest,
  fromBaseUnits,
  type GetTransactionsParams,
  isRainError,
  ProviderId,
  RainError,
  type RainTransaction,
  type SendTokenParams,
  Token,
  type TokenInfo,
  toBaseUnits,
  type WalletProvider,
} from "@rainxyz/core";
import {
  ERC20Calldata,
  isPositiveDecimal,
  RainLogger,
  type TokenMetadataStore,
  toQuantity,
} from "@rainxyz/core/adapter";
import type { PortalAssetBalance, PortalClient, PortalTransaction } from "./PortalClient";
import { mapPortalAuth } from "./PortalErrorMapping";
import type { PortalSessionCoordinator } from "./PortalSessionCoordinator";

export const portalCapabilities: ReadonlySet<Capability> = new Set([Capability.export, Capability.recovery]);

const USER_OPERATION_EVENT = "0x49628fd1471006c1482da88028e9ce4dbb080b815c9b0344d39e5a8e6ec1419f";
const ENTRY_POINTS = [
  "0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789",
  "0x0000000071727De22E5E9d8BAf0edAc6f37da032",
  "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108",
];
const USER_OPERATION_ATTEMPTS = 20;
const NATIVE_DECIMALS = 18;

export interface PortalWalletProviderAdapterOptions {
  /** Read per call, so a retry after a token refresh uses the rebuilt client. */
  portal: () => PortalClient;
  sessions: PortalSessionCoordinator;
  tokenStore: TokenMetadataStore;
  userOperationPollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

interface LogEntry {
  transactionHash?: string;
  data?: string;
}

/** {@link WalletProvider} over `@portal-hq/web`. EVM only. */
export class PortalWalletProviderAdapter implements WalletProvider {
  readonly id = ProviderId.portal;
  readonly capabilities = portalCapabilities;

  readonly #portal: () => PortalClient;
  readonly #sessions: PortalSessionCoordinator;
  readonly #tokenStore: TokenMetadataStore;
  readonly #pollMs: number;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor(options: PortalWalletProviderAdapterOptions) {
    this.#portal = options.portal;
    this.#sessions = options.sessions;
    this.#tokenStore = options.tokenStore;
    this.#pollMs = options.userOperationPollMs ?? 1000;
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  getWalletAddress(): Promise<string> {
    return this.#guard(() => this.#sessions.executeRead(() => this.#address()));
  }

  sendNativeToken(chainId: number, toAddress: string, amount: string): Promise<string> {
    return this.#guard(async () => {
      const value = positiveBaseUnits(amount, this.#tokenStore.nativeCurrency(chainId).decimals);
      const from = await this.#sessions.executeRead(() => this.#address());
      return this.sendTransaction({ chainId, from, to: toAddress, data: "0x", value: toQuantity(value) });
    });
  }

  sendToken(params: SendTokenParams): Promise<string> {
    return this.#guard(async () => {
      const amount = positiveBaseUnits(params.amount, params.decimals);
      const from = await this.#sessions.executeRead(() => this.#address());
      return this.sendTransaction({
        chainId: params.chainId,
        from,
        to: params.contractAddress,
        data: ERC20Calldata.transfer(params.toAddress, amount),
        value: "0x0",
      });
    });
  }

  sendTransaction(request: EvmTransactionRequest): Promise<string> {
    return this.#guard(() => this.#sessions.executeWrite(() => this.#send(request)));
  }

  signTypedData(chainId: number, walletAddress: string, typedDataJson: string): Promise<string> {
    return this.#guard(async () => {
      const signature = await this.#sessions.executeWrite(() =>
        this.#portal().request({
          chainId: caip2(chainId),
          method: "eth_signTypedData_v4",
          params: [walletAddress, typedDataJson],
        }),
      );
      if (typeof signature !== "string") {
        throw new RainError.InternalError("eth_signTypedData_v4 returned no signature");
      }
      return signature;
    });
  }

  estimateTransactionFee(request: EvmTransactionRequest): Promise<string> {
    return this.#guard(async () => {
      const chainId = caip2(request.chainId);
      const gas = await this.#sessions.executeRead(() =>
        this.#quantity(chainId, "eth_estimateGas", [txParam(request)]),
      );
      const gasPrice = await this.#sessions.executeRead(() => this.#quantity(chainId, "eth_gasPrice", []));
      return fromBaseUnits(gas * gasPrice, NATIVE_DECIMALS);
    });
  }

  getBalance(chainId: number, token: Token): Promise<Balance> {
    return this.#guard(() =>
      this.#sessions.executeRead(() =>
        token.type === "native"
          ? this.#nativeBalance(chainId)
          : this.#contractBalance(chainId, token.address),
      ),
    );
  }

  getBalances(chainId: number): Promise<Balance[]> {
    return this.#guard(() =>
      this.#sessions.executeRead(async () => {
        const native = await this.#nativeBalance(chainId);
        const assets = await this.#portal().getAssets(caip2(chainId));
        const output = [native];
        for (const entry of assets.tokenBalances ?? []) {
          const address = entry.metadata?.tokenAddress;
          if (typeof address !== "string" || !address) continue;
          const info = await this.#tokenStore.tokenInfo(chainId, address);
          const raw = rawAmount(entry, info.decimals);
          if (raw <= 0n) continue;
          output.push(
            Balance.create({
              token: Token.contract(address),
              chainId,
              rawAmount: raw,
              decimals: info.decimals,
              symbol: info.symbol ?? entry.symbol,
              name: info.name ?? entry.name,
            }),
          );
        }
        return output;
      }),
    );
  }

  getTransactions(params: GetTransactionsParams): Promise<RainTransaction[]> {
    return this.#guard(async () => {
      const { chainId } = params;
      const rows = await this.#sessions.executeRead(() =>
        this.#portal().getTransactions(caip2(chainId), params.limit, params.offset, params.order),
      );
      const infos = await this.#tokenInfos(chainId, rows);
      const nativeSymbol = this.#tokenStore.nativeCurrency(chainId).symbol;
      return rows.map((row) => toRainTransaction(row, chainId, infos, nativeSymbol));
    });
  }

  async #guard<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw RainError.from(error);
    }
  }

  async #address(): Promise<string> {
    const address = await this.#portal().getEip155Address();
    if (!address) throw new RainError.WalletUnavailable("Portal returned no EVM address");
    return address;
  }

  async #send(request: EvmTransactionRequest): Promise<string> {
    const chainId = caip2(request.chainId);
    const param = txParam(request);
    try {
      await this.#portal().request({ chainId, method: "eth_call", params: [param, "latest"] });
    } catch (error) {
      if (isRainError(error)) throw error;
      throw mapPortalAuth(error) ?? new RainError.TransactionSimulationFailed(error);
    }
    const fromBlock = await this.#blockNumber(chainId);
    const hash = await this.#portal().request({ chainId, method: "eth_sendTransaction", params: [param] });
    if (typeof hash !== "string" || !hash) {
      throw new RainError.InternalError("eth_sendTransaction returned no transaction hash");
    }
    return this.#minedTransactionHash(hash, chainId, fromBlock);
  }

  /**
   * With Account Abstraction on, `eth_sendTransaction` returns a UserOperation hash no node knows;
   * resolve it through the EntryPoint's `UserOperationEvent` to the hash it was mined under.
   */
  async #minedTransactionHash(hash: string, chainId: string, fromBlock: bigint | undefined): Promise<string> {
    if (fromBlock === undefined) return hash;
    for (let attempt = 0; attempt < USER_OPERATION_ATTEMPTS; attempt += 1) {
      if (await this.#isKnownTransaction(hash, chainId)) return hash;
      const event = await this.#userOperationEvent(hash, chainId, fromBlock);
      if (event) {
        if (!event.succeeded) {
          throw new RainError.TransactionSimulationFailed(
            new Error(`UserOperation ${hash} reverted in ${event.transactionHash}`),
            event.transactionHash,
          );
        }
        return event.transactionHash;
      }
      if (attempt < USER_OPERATION_ATTEMPTS - 1) await this.#sleep(this.#pollMs);
    }
    RainLogger.warn("Portal send did not resolve to a mined transaction");
    return hash;
  }

  async #isKnownTransaction(hash: string, chainId: string): Promise<boolean> {
    try {
      const tx = await this.#portal().request({
        chainId,
        method: "eth_getTransactionByHash",
        params: [hash],
      });
      return typeof tx === "object" && tx !== null;
    } catch {
      return false;
    }
  }

  async #userOperationEvent(
    hash: string,
    chainId: string,
    fromBlock: bigint,
  ): Promise<{ transactionHash: string; succeeded: boolean } | undefined> {
    let logs: unknown;
    try {
      logs = await this.#portal().request({
        chainId,
        method: "eth_getLogs",
        params: [
          {
            fromBlock: toQuantity(fromBlock),
            toBlock: "latest",
            address: ENTRY_POINTS,
            topics: [USER_OPERATION_EVENT, hash],
          },
        ],
      });
    } catch {
      return undefined;
    }
    const log = Array.isArray(logs) ? (logs[0] as LogEntry | undefined) : undefined;
    if (!log?.transactionHash) return undefined;
    return { transactionHash: log.transactionHash, succeeded: userOperationSucceeded(log.data) };
  }

  async #blockNumber(chainId: string): Promise<bigint | undefined> {
    try {
      return await this.#quantity(chainId, "eth_blockNumber", []);
    } catch {
      return undefined;
    }
  }

  async #quantity(chainId: string, method: string, params: unknown[]): Promise<bigint> {
    return parseQuantity(await this.#portal().request({ chainId, method, params }), method);
  }

  async #nativeBalance(chainId: number): Promise<Balance> {
    const address = await this.#address();
    const raw = await this.#quantity(caip2(chainId), "eth_getBalance", [address, "latest"]);
    const native = this.#tokenStore.nativeCurrency(chainId);
    return Balance.create({
      token: Token.native,
      chainId,
      rawAmount: raw,
      decimals: native.decimals,
      symbol: native.symbol,
      name: native.name,
    });
  }

  async #contractBalance(chainId: number, tokenAddress: string): Promise<Balance> {
    const address = await this.#address();
    const info = await this.#tokenStore.tokenInfo(chainId, tokenAddress);
    let raw: bigint;
    try {
      const result = await this.#portal().request({
        chainId: caip2(chainId),
        method: "eth_call",
        params: [{ to: tokenAddress, data: ERC20Calldata.balanceOf(address) }, "latest"],
      });
      raw = parseQuantity(result, "balanceOf");
    } catch (error) {
      if (isRainError(error)) throw error;
      throw mapPortalAuth(error) ?? new RainError.ProviderError(error);
    }
    return Balance.create({
      token: Token.contract(tokenAddress),
      chainId,
      rawAmount: raw,
      decimals: info.decimals,
      symbol: info.symbol ?? undefined,
      name: info.name ?? undefined,
    });
  }

  async #tokenInfos(chainId: number, rows: readonly PortalTransaction[]): Promise<Map<string, TokenInfo>> {
    const addresses = new Set<string>();
    for (const row of rows) {
      const address = row.rawContract?.address;
      if (!address) continue;
      const hasValue = typeof row.value === "number" && Number.isFinite(row.value);
      if (hasValue && row.asset) continue;
      addresses.add(address);
    }
    const entries = await Promise.all(
      [...addresses].map(async (address) => {
        try {
          return [address, await this.#tokenStore.tokenInfo(chainId, address)] as const;
        } catch {
          return undefined;
        }
      }),
    );
    return new Map(entries.filter((entry) => entry !== undefined));
  }
}

function caip2(chainId: number): string {
  return `eip155:${chainId}`;
}

function txParam(request: EvmTransactionRequest): Record<string, string> {
  return { from: request.from, to: request.to, value: request.value, data: request.data };
}

function positiveBaseUnits(amount: string, decimals: number): bigint {
  const value = toBaseUnits(amount, decimals);
  if (!isPositiveDecimal(amount))
    throw new RainError.InvalidAmount(amount, "amount must be greater than zero");
  return value;
}

function parseQuantity(value: unknown, method: string): bigint {
  if (typeof value === "string" && /^0x[0-9a-f]+$/i.test(value)) return BigInt(value);
  if (typeof value === "string" && /^\d+$/.test(value)) return BigInt(value);
  if (value === "0x") return 0n;
  throw new RainError.InternalError(`${method} returned a malformed quantity`);
}

/** `UserOperationEvent` data is `(nonce, success, actualGasCost, actualGasUsed)`; unreadable counts as success. */
function userOperationSucceeded(data: string | undefined): boolean {
  if (!data?.startsWith("0x")) return true;
  const words = data.slice(2);
  if (words.length < 128) return true;
  return /[^0]/.test(words.slice(64, 128));
}

function rawAmount(entry: PortalAssetBalance, decimals: number): bigint {
  if (/^\d+$/.test(entry.rawBalance ?? "")) return BigInt(entry.rawBalance);
  try {
    return toBaseUnits(entry.balance, decimals);
  } catch {
    return 0n;
  }
}

function toRainTransaction(
  row: PortalTransaction,
  chainId: number,
  infos: ReadonlyMap<string, TokenInfo>,
  nativeSymbol: string,
): RainTransaction {
  const contract = row.rawContract?.address || undefined;
  const info = contract ? infos.get(contract) : undefined;
  const decimalField = Number(row.rawContract?.decimal);
  const decimals = Number.isInteger(decimalField) && row.rawContract?.decimal ? decimalField : info?.decimals;
  const rawValue = hexToDecimalString(row.rawContract?.value);
  let value =
    typeof row.value === "number" && Number.isFinite(row.value) ? decimalString(row.value) : undefined;
  if (value === undefined && rawValue !== undefined && decimals !== undefined) {
    value = fromBaseUnits(BigInt(rawValue), decimals);
  }
  return {
    hash: row.hash,
    uniqueId: row.uniqueId,
    blockNumber: row.blockNum,
    timestamp: row.metadata?.blockTimestamp ? zuluTimestamp(row.metadata.blockTimestamp) : undefined,
    from: row.from,
    to: row.to ?? undefined,
    value,
    asset: row.asset || (contract ? (info?.symbol ?? undefined) : nativeSymbol),
    tokenAddress: contract,
    rawValue,
    decimals,
    category: row.category,
    chainId: row.chainId ?? chainId,
  };
}

function hexToDecimalString(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  if (/^0x[0-9a-f]*$/i.test(value)) return value === "0x" ? "0" : BigInt(value).toString();
  return /^\d+$/.test(value) ? value : undefined;
}

/** Portal reports `value` as a float; its shortest printed form keeps 0.1 as "0.1". */
function decimalString(value: number): string {
  const text = String(value);
  if (!/e/i.test(text)) return text;
  return value.toFixed(20).replace(/\.?0+$/, "");
}

/** Second-precision UTC ISO-8601; unparseable input passes through. */
function zuluTimestamp(raw: string): string {
  const time = Date.parse(raw);
  if (Number.isNaN(time)) return raw;
  return `${new Date(time).toISOString().slice(0, 19)}Z`;
}
