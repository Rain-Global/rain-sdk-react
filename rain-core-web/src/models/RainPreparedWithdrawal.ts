import type { RainTransactionParameters } from "./RainTransactionParameters";
import type { UnsignedSolanaTransfer } from "./UnsignedSolanaTransfer";

/**
 * A collateral withdrawal built but not broadcast, for the host to submit itself. Building it still
 * prompts the wallet to sign EIP-712 (EVM) and reads the collateral's admin set. A Solana blockhash
 * lasts 60–90 s, so submit promptly or re-prepare.
 */
export type RainPreparedWithdrawal =
  | { readonly type: "evm"; readonly parameters: RainTransactionParameters }
  | { readonly type: "solana"; readonly transfer: UnsignedSolanaTransfer };
