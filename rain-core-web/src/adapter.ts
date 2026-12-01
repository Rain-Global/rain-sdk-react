/**
 * Core internals for Rain's provider adapters. Not API for host apps: no compatibility guarantee.
 *
 * @packageDocumentation
 * @internal
 */

export {
  SOL_DECIMALS,
  SOLANA_DEVNET,
  SOLANA_MAINNET,
  SOLANA_TESTNET,
  SolanaChains,
} from "./constants/SolanaChains";
export { TokenRegistry } from "./constants/TokenRegistry";
export { noRpcEndpointConfigured } from "./core/RainError";
export { RainLogger } from "./core/RainLogger";
export { WalletProviderDefaults } from "./provider/WalletProvider";
export { ERC20Calldata, erc20Abi, parseAbiString, parseUint } from "./services/chain-reader/abi";
export { type ChainReader, EvmChainReader, type MinedReceipt } from "./services/chain-reader/EvmChainReader";
export { JsonRpcClient, type JsonRpcClientOptions } from "./services/chain-reader/JsonRpcClient";
export { Multicall3 } from "./services/chain-reader/Multicall3";
export { RainSolanaSupport } from "./services/solana/RainSolanaSupport";
export { SolanaChainReader } from "./services/solana/SolanaChainReader";
export {
  SolanaCollateralAccounts,
  SolanaCollateralWithdrawComposer,
  SolanaWithdrawMessages,
} from "./services/solana/SolanaCollateralWithdraw";
export { SolanaInstructions } from "./services/solana/SolanaInstructions";
export { SolanaProgramAddress } from "./services/solana/SolanaProgramAddress";
export {
  type SolanaAccountInfo,
  type SolanaMintInfo,
  SolanaRpcClient,
  type SolanaSimulation,
  type SolanaTokenAccount,
} from "./services/solana/SolanaRpcClient";
export {
  AccountMeta,
  type Instruction,
  SolanaPrograms,
  SolanaTransactionBuilder,
} from "./services/solana/SolanaTransactionBuilder";
export {
  type DecodedSolanaTokenTransfer,
  type DecodedSolanaTransfer,
  SolanaTransactionDecoder,
} from "./services/solana/SolanaTransactionDecoder";
export { SolanaTransferComposer } from "./services/solana/SolanaTransferComposer";
export { TokenInfoValidation } from "./services/token-store/TokenInfoValidation";
export { TokenMetadataStore } from "./services/token-store/TokenMetadataStore";
export {
  type CollateralAdminCheck,
  TransactionBuilder,
} from "./services/transaction-builder/TransactionBuilder";
export {
  type SessionBackend,
  SessionCoordinator,
  type SessionCoordinatorOptions,
  type SessionSnapshot,
} from "./session/SessionCoordinator";
export { StateStream } from "./session/StateStream";
export {
  compareDecimals,
  isPositiveDecimal,
  MAX_DECIMALS,
  MAX_UINT256,
  normalizeDecimal,
} from "./utils/amounts";
export { decodeBase58, encodeBase58 } from "./utils/base58";
export { decodeBase64Strict, encodeBase64 } from "./utils/base64";
export {
  bytesToHex,
  hexToBytes,
  isEvmAddress,
  strippingHexPrefix,
  toQuantity,
  validateAndChecksum,
} from "./utils/hex";
export { isSecureUrl } from "./utils/url";
