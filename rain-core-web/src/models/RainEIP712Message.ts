import { bytesToHex } from "../utils/hex";

/**
 * The EIP-712 message a wallet signs to authorize a withdrawal, plus the salt bound into it. Feed the
 * same salt back into `buildWithdrawTransactionData` as `walletSalt`; a new salt would not match the
 * signature.
 */
export class RainEIP712Message {
  readonly #salt: Uint8Array;

  /** @internal */
  constructor(
    /** The serialized EIP-712 typed-data JSON to hand to the wallet. */
    readonly message: string,
    salt: Uint8Array,
  ) {
    this.#salt = salt.slice();
  }

  /** The 32-byte salt bound into `message`. A copy. */
  get salt(): Uint8Array {
    return this.#salt.slice();
  }

  /** `salt` as `0x`-prefixed lowercase hex. */
  get saltHex(): string {
    return bytesToHex(this.#salt);
  }
}
