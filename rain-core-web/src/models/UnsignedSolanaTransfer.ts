import { bytesToHex } from "../utils/hex";

/**
 * An unsigned Solana transaction ready for a wallet to sign. Hosts read it from a Solana
 * `RainPreparedWithdrawal`; adapters receive it from core's Solana support.
 */
export class UnsignedSolanaTransfer {
  readonly #transaction: Uint8Array;

  /** @internal */
  constructor(
    transaction: Uint8Array,
    /** The base58 blockhash the transaction was built against (fetched at `finalized`). */
    readonly recentBlockhash: string,
    /** True when the transfer creates the recipient's token account, whose rent the sender pays even when sponsored. */
    readonly createsRecipientAccount: boolean = false,
  ) {
    this.#transaction = transaction.slice();
  }

  /** The serialized transaction (signature slots zeroed). A copy. */
  get transaction(): Uint8Array {
    return this.#transaction.slice();
  }

  /** `transaction` as hex without a `0x` prefix. */
  get transactionHex(): string {
    return bytesToHex(this.#transaction, false);
  }
}
