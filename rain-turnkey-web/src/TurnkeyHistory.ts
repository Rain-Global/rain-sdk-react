import {
  fromBaseUnits,
  type RainTransaction,
  RainTransactionCategory,
  type RainTransactionOrder,
} from "@rainxyz/core";
import { MAX_DECIMALS } from "@rainxyz/core/adapter";

/** One row of `list_eth_transaction_history` / `list_sol_transaction_history`, read defensively. */
export interface IndexedHistoryRow {
  hash: string;
  block?: { number?: string; hash?: string; timestamp?: string } | undefined;
  status?: string | undefined;
  txFrom?: string | undefined;
  txTo?: string | undefined;
  transfer?: IndexedHistoryTransfer | undefined;
  sponsored?: boolean | undefined;
}

export interface IndexedHistoryTransfer {
  direction?: string;
  asset?: { caip19?: string; symbol?: string; name?: string; decimals?: number };
  amount?: string;
  counterparty?: string;
  display?: { crypto?: string; usd?: string };
}

const NATIVE_ASSET_NAMESPACE = "slip44";
const PENDING_ROW_EPOCH = Number.POSITIVE_INFINITY;

/** Fetch window for history: enough rows to honor `offset`, capped at the API's 100. */
export function historyFetchLimit(limit: number | undefined, offset: number | undefined): number {
  return Math.min(Math.max((limit ?? 10) + (offset ?? 0), 1), 100);
}

/**
 * Maps an indexed row onto the Rain model. The first transfer supplies counterparty, asset and
 * amount; a row without transfers (a plain contract call) keeps the transaction-level addresses.
 */
export function indexedTransaction(
  chainId: number,
  caip2: string,
  walletAddress: string,
  row: IndexedHistoryRow,
): RainTransaction {
  const transfer = row.transfer;
  const incoming = transfer?.direction?.toUpperCase() === "IN";
  const counterparty = transfer?.counterparty?.trim() ? transfer.counterparty : undefined;
  const asset = transfer?.asset?.caip19 ? caip19Asset(transfer.asset.caip19, caip2) : undefined;
  const tokenAddress = asset && asset.namespace !== NATIVE_ASSET_NAMESPACE ? asset.reference : undefined;
  const rawDecimals = transfer?.asset?.decimals;
  const decimals =
    typeof rawDecimals === "number" &&
    Number.isInteger(rawDecimals) &&
    rawDecimals >= 0 &&
    rawDecimals <= MAX_DECIMALS
      ? rawDecimals
      : undefined;

  let from: string;
  let to: string | undefined;
  if (transfer) {
    // Direction is relative to the queried address, even when the transaction-level `from` is a
    // sponsor or relayer.
    from = incoming ? (counterparty ?? row.txFrom ?? walletAddress) : walletAddress;
    to = incoming ? walletAddress : (counterparty ?? row.txTo);
  } else {
    from = row.txFrom ?? walletAddress;
    to = row.txTo;
  }

  const displayValues: Record<string, string> = {};
  if (transfer?.display?.crypto) displayValues.crypto = transfer.display.crypto;
  if (transfer?.display?.usd) displayValues.usd = transfer.display.usd;

  return {
    hash: row.hash,
    uniqueId: row.hash,
    blockNumber: row.block?.number,
    timestamp: normalizedTimestamp(row.block?.timestamp),
    from,
    to,
    value:
      transfer?.amount !== undefined && decimals !== undefined
        ? scaled(transfer.amount, decimals)
        : undefined,
    asset: transfer?.asset?.symbol,
    tokenAddress,
    rawValue: transfer?.amount,
    decimals,
    category: indexedCategory(asset?.namespace),
    chainId,
    metadata: {
      caip2,
      status: indexerStatus(row.status),
      sponsored: row.sponsored,
      type: transfer ? (incoming ? "transferReceived" : "transferSent") : undefined,
      displayValues: Object.keys(displayValues).length > 0 ? displayValues : undefined,
    },
  };
}

/** Sort key for an indexed row; a row not yet mined sorts as newest. */
export function rowEpochSeconds(timestamp: string | undefined): number {
  if (!timestamp) return PENDING_ROW_EPOCH;
  const millis = Date.parse(timestamp);
  return Number.isNaN(millis) ? PENDING_ROW_EPOCH : millis / 1000;
}

/** Stable sort by epoch (ties keep the API's order), then the `offset`/`limit` window. */
export function sortAndSlice<T>(
  rows: ReadonlyArray<readonly [number, T]>,
  limit: number | undefined,
  offset: number | undefined,
  order: RainTransactionOrder | undefined,
): T[] {
  const ascending = order === "asc";
  const sorted = rows
    .map((row, index) => ({ epoch: row[0], value: row[1], index }))
    .sort((a, b) => {
      if (a.epoch !== b.epoch) return ascending ? compare(a.epoch, b.epoch) : compare(b.epoch, a.epoch);
      return ascending ? b.index - a.index : a.index - b.index;
    });
  const start = offset ?? 0;
  return sorted.slice(start, limit === undefined ? undefined : start + limit).map((row) => row.value);
}

function compare(a: number, b: number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** ISO-8601 at second precision. */
export function isoSeconds(epochSeconds: number): string {
  return new Date(Math.floor(epochSeconds) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function normalizedTimestamp(timestamp: string | undefined): string | undefined {
  if (!timestamp) return undefined;
  const epoch = rowEpochSeconds(timestamp);
  return epoch === PENDING_ROW_EPOCH ? timestamp : isoSeconds(epoch);
}

function scaled(amount: string, decimals: number): string | undefined {
  if (!/^\d+$/.test(amount)) return undefined;
  return fromBaseUnits(BigInt(amount), decimals);
}

function caip19Asset(caip19: string, caip2: string): { namespace: string; reference: string } | undefined {
  const prefix = `${caip2}/`;
  if (!caip19.startsWith(prefix)) return undefined;
  const rest = caip19.slice(prefix.length);
  const colon = rest.indexOf(":");
  if (colon <= 0) return undefined;
  const namespace = rest.slice(0, colon);
  const reference = rest.slice(colon + 1).split("/")[0] ?? "";
  return reference ? { namespace, reference } : undefined;
}

function indexedCategory(namespace: string | undefined): RainTransactionCategory {
  switch (namespace) {
    case undefined:
    case NATIVE_ASSET_NAMESPACE:
      return RainTransactionCategory.external;
    case "erc20":
      return RainTransactionCategory.erc20;
    case "erc721":
      return RainTransactionCategory.erc721;
    case "erc1155":
      return RainTransactionCategory.erc1155;
    default:
      return RainTransactionCategory.token;
  }
}

/** `EXECUTION_REVERTED` becomes `executionReverted`. */
function indexerStatus(status: string | undefined): string | undefined {
  if (!status) return undefined;
  const parts = status.toLowerCase().split("_").filter(Boolean);
  if (parts.length === 0) return undefined;
  return (
    parts[0] +
    parts
      .slice(1)
      .map((part) => part[0]!.toUpperCase() + part.slice(1))
      .join("")
  );
}
