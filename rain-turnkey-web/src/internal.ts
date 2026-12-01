/**
 * Managed Turnkey: the SDK owns the client and authentication. Internal to the Rain SDK, consumed
 * only by `@rainxyz/wallet`; no compatibility guarantee.
 *
 * @internal
 * @packageDocumentation
 */

export {
  ETHEREUM_ACCOUNT,
  type ManagedTurnkeyClient,
  SOLANA_ACCOUNT,
  type TurnkeyAuthState,
  type TurnkeyLoginOutcome,
  type TurnkeyMaskedContact,
  type WalletAccountSpec,
} from "./managed/ManagedTurnkeyAuth";
export {
  type ManagedTurnkeyConfig,
  ManagedTurnkeyProvider,
  type ManagedTurnkeySeams,
  resetManagedTurnkeyForTests,
} from "./managed/ManagedTurnkeyProvider";
export { browserSessionSync, type SessionSync, type SessionSyncEvent } from "./managed/SessionSync";
export {
  type CanonicalContact,
  canonicalContact,
  type TurnkeyLoginContact,
} from "./managed/TurnkeyLoginContact";
export { TurnkeyBroadcastChains } from "./TurnkeyBroadcastChains";
export type {
  ExportFrame,
  ExportFrameOptions,
  TurnkeyKeyAccount,
} from "./TurnkeyExport";
export { TurnkeyProvider, type TurnkeySessionPolicy, type TurnkeySessionState } from "./TurnkeyProvider";
