/**
 * A wallet-agnostic EVM transaction in JSON-RPC wire format, ready for `eth_sendTransaction` or any
 * provider. Returned by `RainSdk.buildTransactionParameters` and inside an EVM
 * `RainPreparedWithdrawal`.
 */
export interface RainTransactionParameters {
  readonly from: string;
  readonly to: string;
  /** Wei as hex (`"0x0"` for non-payable calls). */
  readonly value: string;
  /** Hex calldata. */
  readonly data: string;
}

/** Result of a token transfer. */
export interface RainTokenTransferResult {
  readonly transactionHash: string;
}

/**
 * Result of an ERC-20 approval. The approval only takes effect once mined; pass the hash to
 * `confirmTokenAllowance`, since an immediate `getTokenAllowance` read can still see the old value.
 */
export interface RainTokenApprovalResult {
  readonly transactionHash: string;
}
