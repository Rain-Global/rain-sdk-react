/** Sort order for transaction history. */
export type RainTransactionOrder = "asc" | "desc";

/**
 * Transaction category. Extensible: Portal passes its indexer's vocabulary through, and an
 * unrecognized value is kept, not dropped.
 */
export type RainTransactionCategory =
  | "external"
  | "token"
  | "erc20"
  | "erc721"
  | "erc1155"
  | "internal"
  | (string & {});

export const RainTransactionCategory = {
  external: "external",
  /** A fungible-token transfer whose standard the provider does not name (Solana SPL). */
  token: "token",
  erc20: "erc20",
  erc721: "erc721",
  erc1155: "erc1155",
  /** A transfer made by a contract while executing another transaction. */
  contractInternal: "internal",
} as const;

/** Indexer-supplied detail, populated only by providers whose history source carries it. */
export interface RainTransactionMetadata {
  readonly caip2?: string | undefined;
  readonly status?: string | undefined;
  readonly sponsored?: boolean | undefined;
  readonly privyTransactionId?: string | undefined;
  readonly userOperationHash?: string | undefined;
  readonly type?: string | undefined;
  readonly displayValues?: Readonly<Record<string, string>> | undefined;
  /** SPL only: the sender's token account. */
  readonly sourceTokenAccount?: string | undefined;
  /** SPL only: the recipient's token account; `to` holds the wallet where resolvable. */
  readonly destinationTokenAccount?: string | undefined;
}

/** A wallet transaction returned by `getTransactions`. Vendor-agnostic. */
export interface RainTransaction {
  /** Hash (EVM) or signature (Solana). May be a provider activity id before the hash is known. */
  readonly hash: string;
  /** Provider row id, when there is one. Not a reliable list key. */
  readonly uniqueId?: string | undefined;
  readonly blockNumber?: string | undefined;
  /** ISO-8601. */
  readonly timestamp?: string | undefined;
  readonly from: string;
  readonly to?: string | undefined;
  /** Human-unit decimal string; `undefined` when decimals could not be resolved (`rawValue` still set). */
  readonly value?: string | undefined;
  readonly asset?: string | undefined;
  /** Contract (EVM) or mint (Solana); `undefined` for a native transfer. */
  readonly tokenAddress?: string | undefined;
  /** Base units as an unscaled decimal string. */
  readonly rawValue?: string | undefined;
  readonly decimals?: number | undefined;
  readonly category?: RainTransactionCategory | undefined;
  readonly chainId: number;
  readonly metadata?: RainTransactionMetadata | undefined;
}
