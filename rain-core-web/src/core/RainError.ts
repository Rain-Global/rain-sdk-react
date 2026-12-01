/**
 * The `RAIN_*` codes every {@link RainError} carries. The values are a published contract shared with
 * the iOS and Android SDKs; hosts branch on them, never on the message.
 */
export const RainErrorCode = {
  sdkNotInitialized: "RAIN_101",
  invalidConfig: "RAIN_102",
  invalidRpcUrl: "RAIN_103",
  chainNotSupported: "RAIN_104",
  tokenExpired: "RAIN_201",
  unauthorized: "RAIN_202",
  invalidLoginCode: "RAIN_203",
  networkError: "RAIN_301",
  transactionPending: "RAIN_302",
  transactionOutcomeUnknown: "RAIN_305",
  userRejected: "RAIN_401",
  insufficientFunds: "RAIN_402",
  transactionSimulationFailed: "RAIN_403",
  walletUnavailable: "RAIN_404",
  withdrawalRevertedByNetwork: "RAIN_405",
  invalidAmount: "RAIN_406",
  walletNotAuthorized: "RAIN_407",
  providerError: "RAIN_501",
  internalError: "RAIN_502",
} as const;
export type RainErrorCode = (typeof RainErrorCode)[keyof typeof RainErrorCode];

const BRAND = Symbol.for("xyz.rain.RainError");

/** Every case name, payload-insensitive. Several cases share a code, so this tells them apart. */
export type RainErrorKind =
  | "sdkNotInitialized"
  | "invalidConfig"
  | "providerNotRegistered"
  | "invalidRpcUrl"
  | "chainNotSupported"
  | "tokenExpired"
  | "unauthorized"
  | "invalidLoginCode"
  | "networkError"
  | "transactionPending"
  | "transactionOutcomeUnknown"
  | "userRejected"
  | "insufficientFunds"
  | "transactionSimulationFailed"
  | "walletUnavailable"
  | "withdrawalRevertedByNetwork"
  | "invalidAmount"
  | "walletNotAuthorized"
  | "insufficientTokenBalance"
  | "tokenAccountNotFound"
  | "tokenNotFound"
  | "invalidRecipient"
  | "providerError"
  | "internalError";

/**
 * Maps a vendor error into a {@link RainError}, or returns `undefined` when it does not recognize it.
 * Adapters register one from their constructor so core classifies their errors without importing the
 * vendor SDK.
 */
export type RainErrorMapper = (error: unknown) => RainError | undefined;

const externalMappers: RainErrorMapper[] = [];

const USER_REJECTED_PHRASES = [
  "user rejected",
  "user denied",
  "user cancelled",
  "user canceled",
  "user declined",
  "rejected by user",
  "denied by user",
  "cancelled by user",
  "canceled by user",
  "rejected by the user",
  "denied by the user",
  "cancelled by the user",
  "canceled by the user",
];
const INSUFFICIENT_FUNDS_PHRASES = [
  "insufficient funds",
  "insufficient balance",
  "insufficient lamports",
  // Solana: "Attempt to debit an account but found no record of a prior credit".
  "found no record of a prior credit",
];
const USER_REJECTED_CODE = /\bcode\W{0,3}4001\b|[[(]4001[\])]/;

function messageOf(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === "string") return cause;
  return cause === undefined ? "" : String(cause);
}

/**
 * Base class of every error the SDK throws. Branch on {@link RainError.code} (or `instanceof` a
 * subclass such as `RainError.TokenExpired`); use {@link isRainError} when two copies of the package
 * may share a bundle.
 */
export class RainError extends Error {
  /** The published `RAIN_xxx` code. */
  readonly code: RainErrorCode;
  /** The case name, e.g. `"tokenAccountNotFound"`; distinguishes cases that share a code. */
  readonly kind: RainErrorKind;

  protected constructor(kind: RainErrorKind, code: RainErrorCode, message?: string, cause?: unknown) {
    super(
      `RainSDK Error [${code}]: ${message ?? "See docs for details"}`,
      cause === undefined ? undefined : { cause },
    );
    this.name = "RainError";
    this.kind = kind;
    this.code = code;
  }

  /** Same case and code, payload-insensitive. */
  matches(other: RainError): boolean {
    return this.code === other.code && this.kind === other.kind;
  }

  /** Registers an adapter's vendor-error mapper; consulted in registration order by {@link RainError.from}. */
  static registerErrorMapper(mapper: RainErrorMapper): void {
    if (!externalMappers.includes(mapper)) externalMappers.push(mapper);
  }

  /**
   * Maps any thrown value to a `RainError`: a `RainError` passes through, adapter mappers go first,
   * then WebAuthn cancellation and fetch failures, then vendor prose; everything else is
   * `ProviderError`.
   */
  static from(error: unknown): RainError {
    if (isRainError(error)) return error;
    for (const mapper of externalMappers) {
      const mapped = mapper(error);
      if (mapped) return mapped;
    }
    if (isDomException(error, "NotAllowedError") || isDomException(error, "AbortError")) {
      return new RainError.UserRejected(error);
    }
    if (error instanceof TypeError && /fetch|network|load failed/i.test(error.message)) {
      return new RainError.NetworkError(error.message, error);
    }
    return RainError.fromVendorError(error) ?? new RainError.ProviderError(error);
  }

  /**
   * Classifies free-text vendor prose into `UserRejected` / `InsufficientFunds`, or `undefined` when
   * it matches neither. Every phrase is at least two words: a lone "rejected" says nothing.
   */
  static fromVendorMessage(message: string | undefined | null): RainError | undefined {
    if (!message) return undefined;
    const text = normalizeVendorText(message);
    if (!text.trim()) return undefined;
    if (USER_REJECTED_CODE.test(text)) return new RainError.UserRejected();
    if (USER_REJECTED_PHRASES.some((p) => text.includes(p))) return new RainError.UserRejected();
    if (INSUFFICIENT_FUNDS_PHRASES.some((p) => text.includes(p))) return new RainError.InsufficientFunds();
    return undefined;
  }

  /** {@link RainError.fromVendorMessage} over an error's type name, message and EIP-1193 `code`. */
  static fromVendorError(error: unknown): RainError | undefined {
    if (isDomException(error, "AbortError")) return undefined;
    if (typeof error === "object" && error !== null && (error as { code?: unknown }).code === 4001) {
      return new RainError.UserRejected(error);
    }
    const name = error instanceof Error ? error.constructor.name : "";
    return RainError.fromVendorMessage(`${name} ${messageOf(error)}`);
  }
}

Object.defineProperty(RainError.prototype, BRAND, { value: true });

/** True for any `RainError`, including one thrown by a second copy of the package. */
export function isRainError(error: unknown): error is RainError {
  return typeof error === "object" && error !== null && (error as Record<symbol, unknown>)[BRAND] === true;
}

function isDomException(error: unknown, name: string): boolean {
  return typeof error === "object" && error !== null && (error as { name?: unknown }).name === name;
}

function normalizeVendorText(message: string): string {
  let out = "";
  let previousWasLower = false;
  for (const ch of message) {
    const upper = ch !== ch.toLowerCase();
    if (upper && previousWasLower) out += " ";
    out += ch;
    previousWasLower = ch !== ch.toUpperCase();
  }
  return out.toLowerCase();
}

function amountText(amount: string | undefined, currency: string | undefined): string {
  if (amount === undefined) return "unknown";
  return currency ? `${amount} ${currency}` : amount;
}

export namespace RainError {
  /** RAIN_101: a business method was called before the SDK was built, or after `close()`. */
  export class SdkNotInitialized extends RainError {
    constructor() {
      super("sdkNotInitialized", RainErrorCode.sdkNotInitialized);
    }
  }

  /** RAIN_102: invalid SDK configuration or parameter; `details` says what was wrong. */
  export class InvalidConfig extends RainError {
    constructor(readonly details: string) {
      super("invalidConfig", RainErrorCode.invalidConfig, `Invalid Config: ${details}`);
    }
  }

  /** RAIN_102: no provider registered for the requested id, or none matched the capability. */
  export class ProviderNotRegistered extends RainError {
    constructor(readonly details: string) {
      super("providerNotRegistered", RainErrorCode.invalidConfig, `Provider not registered: ${details}`);
    }
  }

  /** RAIN_103: an RPC URL could not be parsed. */
  export class InvalidRpcUrl extends RainError {
    constructor(readonly rpcUrl: string) {
      super("invalidRpcUrl", RainErrorCode.invalidRpcUrl, `Invalid RPC URL: ${rpcUrl}`);
    }
  }

  /**
   * RAIN_104: the active wallet provider cannot broadcast on this chain, so a send was refused before
   * any signing or network work. Reads, estimates and `prepareWithdrawal` are never gated.
   */
  export class ChainNotSupported extends RainError {
    constructor(
      readonly chainId: number,
      readonly details: string,
    ) {
      super(
        "chainNotSupported",
        RainErrorCode.chainNotSupported,
        `Sends not supported on chain ${chainId}: ${details}`,
      );
    }
  }

  /** RAIN_201: the wallet provider session has expired or is no longer valid. */
  export class TokenExpired extends RainError {
    constructor() {
      super("tokenExpired", RainErrorCode.tokenExpired);
    }
  }

  /** RAIN_202: the backend rejected the caller's credentials or permissions. */
  export class Unauthorized extends RainError {
    constructor(readonly details: string = "Invalid credentials or insufficient permissions") {
      super("unauthorized", RainErrorCode.unauthorized, details);
    }
  }

  /**
   * RAIN_203: the one-time login code was rejected (wrong, expired or already used). The challenge
   * stays open; ask the user to retype the code or request a new one.
   */
  export class InvalidLoginCode extends RainError {
    constructor() {
      super(
        "invalidLoginCode",
        RainErrorCode.invalidLoginCode,
        "Login code rejected — ask the user to re-enter it or request a new one",
      );
    }
  }

  /** RAIN_301: connectivity problems reaching an API or a chain node. */
  export class NetworkError extends RainError {
    constructor(message?: string, cause?: unknown) {
      super("networkError", RainErrorCode.networkError, message, cause);
    }
  }

  /**
   * RAIN_302: the transaction was submitted but not confirmed before polling stopped. NOT a failure:
   * resume from `statusId`; resending risks a duplicate transfer.
   */
  export class TransactionPending extends RainError {
    constructor(readonly statusId: string) {
      super(
        "transactionPending",
        RainErrorCode.transactionPending,
        `Transaction submitted but not yet confirmed (statusId=${statusId}). Not a failure: resume polling with the status id; do not resend.`,
      );
    }
  }

  /** RAIN_305: the provider may have accepted the send before its answer was lost. It may still land; do not resend blindly. */
  export class TransactionOutcomeUnknown extends RainError {
    constructor(details: string) {
      super("transactionOutcomeUnknown", RainErrorCode.transactionOutcomeUnknown, details);
    }
  }

  /** RAIN_401: the user cancelled the request in the wallet UI or the passkey prompt. */
  export class UserRejected extends RainError {
    constructor(cause?: unknown) {
      super("userRejected", RainErrorCode.userRejected, undefined, cause);
    }
  }

  /**
   * RAIN_402: the wallet holds too little of the chain's native currency for the amount, the fee or
   * account rent. Amounts are decimal strings in `currency` units, when known.
   */
  export class InsufficientFunds extends RainError {
    constructor(
      readonly required?: string,
      readonly available?: string,
      readonly currency?: string,
    ) {
      super(
        "insufficientFunds",
        RainErrorCode.insufficientFunds,
        `Insufficient funds for the amount, the network fee or account rent: required ${amountText(required, currency)}, available ${amountText(available, currency)}`,
      );
    }
  }

  /**
   * RAIN_403: the chain refused the transaction — the dry run reverted, or the provider reported a
   * failed or reverted send. `transactionId` names an included-and-reverted transaction, when known.
   */
  export class TransactionSimulationFailed extends RainError {
    constructor(
      cause?: unknown,
      readonly transactionId?: string,
    ) {
      super(
        "transactionSimulationFailed",
        RainErrorCode.transactionSimulationFailed,
        `Transaction simulation failed: ${messageOf(cause)}`,
        cause,
      );
    }
  }

  /** RAIN_404: the provider returned no usable wallet address. */
  export class WalletUnavailable extends RainError {
    constructor(readonly details: string = "No wallet address from the wallet provider") {
      super("walletUnavailable", RainErrorCode.walletUnavailable, details);
    }
  }

  /**
   * RAIN_405: the collateral contract rejected the withdrawal — typically a used or expired admin
   * signature, or a duplicate inside the cooldown window.
   */
  export class WithdrawalRevertedByNetwork extends RainError {
    constructor(
      readonly details: string = "Withdrawal reverted by the network",
      cause?: unknown,
      readonly transactionId?: string,
    ) {
      super("withdrawalRevertedByNetwork", RainErrorCode.withdrawalRevertedByNetwork, details, cause);
    }
  }

  /** RAIN_406: the amount is invalid for the token (too many decimals, negative, not a decimal string). */
  export class InvalidAmount extends RainError {
    constructor(
      readonly amount: string,
      readonly reason: string,
    ) {
      super("invalidAmount", RainErrorCode.invalidAmount, `Invalid amount (${amount}): ${reason}`);
    }
  }

  /** RAIN_407: the signing wallet is not an admin of the collateral contract. */
  export class WalletNotAuthorized extends RainError {
    constructor(
      readonly walletAddress: string,
      readonly proxyAddress: string,
    ) {
      super(
        "walletNotAuthorized",
        RainErrorCode.walletNotAuthorized,
        `Wallet ${walletAddress} is not an admin of collateral contract ${proxyAddress}`,
      );
    }
  }

  /** RAIN_402: the wallet holds less of the token than the transfer asks for. */
  export class InsufficientTokenBalance extends RainError {
    constructor(
      readonly requested: string,
      readonly available: string,
      readonly token: string,
    ) {
      super(
        "insufficientTokenBalance",
        RainErrorCode.insufficientFunds,
        `Insufficient balance for ${token}: requested ${requested}, available ${available}`,
      );
    }
  }

  /** RAIN_402: the wallet has no account for this token (on Solana, no token account for the mint). */
  export class TokenAccountNotFound extends RainError {
    constructor(
      readonly walletAddress: string,
      readonly token: string,
    ) {
      super(
        "tokenAccountNotFound",
        RainErrorCode.insufficientFunds,
        `Wallet ${walletAddress} holds no account for token ${token}`,
      );
    }
  }

  /** RAIN_102: no token exists at this address on this chain. */
  export class TokenNotFound extends RainError {
    constructor(
      readonly token: string,
      readonly chainId: number,
    ) {
      super("tokenNotFound", RainErrorCode.invalidConfig, `No token found at ${token} on chainId=${chainId}`);
    }
  }

  /** RAIN_102: the recipient cannot receive this transfer. */
  export class InvalidRecipient extends RainError {
    constructor(
      readonly address: string,
      readonly reason: string,
    ) {
      super("invalidRecipient", RainErrorCode.invalidConfig, `Invalid recipient ${address}: ${reason}`);
    }
  }

  /** RAIN_501: an unhandled error inside the wallet provider. */
  export class ProviderError extends RainError {
    constructor(cause?: unknown) {
      super("providerError", RainErrorCode.providerError, `Provider Error: ${messageOf(cause)}`, cause);
    }
  }

  /** RAIN_502: an internal failure, such as malformed EIP-712 data. */
  export class InternalError extends RainError {
    constructor(
      readonly details: string,
      cause?: unknown,
    ) {
      super("internalError", RainErrorCode.internalError, details, cause);
    }
  }
}

/** The one message for a chain the SDK was not built with. */
export function noRpcEndpointConfigured(chainId: number): RainError.InvalidConfig {
  return new RainError.InvalidConfig(`No RPC endpoint configured for chainId=${chainId}`);
}
