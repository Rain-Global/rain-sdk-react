import { isRainError, RainError } from "@rainxyz/core";
import { RainApiAuthError } from "./managed/RainApiAuthBackend";

// gRPC status codes Turnkey's API answers with (TurnkeyRequestError.code).
const GRPC_INVALID_ARGUMENT = 3;
const GRPC_DEADLINE_EXCEEDED = 4;
const GRPC_PERMISSION_DENIED = 7;
const GRPC_RESOURCE_EXHAUSTED = 8;
const GRPC_INTERNAL = 13;
const GRPC_UNAVAILABLE = 14;
const GRPC_UNAUTHENTICATED = 16;

const SESSION_CODES = new Set(["SESSION_EXPIRED", "NO_SESSION_FOUND", "UNAUTHORIZED"]);
const CANCEL_CODES = new Set(["USER_CANCELED", "SELECT_PASSKEY_CANCELLED"]);
const NETWORK_CODES = new Set(["NETWORK_ERROR", "TIMEOUT", "SERVICE_UNAVAILABLE", "GATEWAY_TIMEOUT"]);
const MISCONFIGURED_CODES = new Set([
  "CLIENT_NOT_INITIALIZED",
  "CONFIG_NOT_INITIALIZED",
  "INVALID_CONFIGURATION",
  "MISSING_PARAMS",
  "BAD_RESPONSE",
]);
const REJECTED_CODE_STATUSES = new Set([400, 401, 403]);
const REFUSED_GRPC_CODES = new Set([3, 5, 6, 7, 9, 11]);
const MAY_FOLLOW_ACCEPTANCE = new Set([401, 408, 429]);
const SETTLED_ACTIVITY_STATUSES = new Set(["ACTIVITY_STATUS_FAILED", "ACTIVITY_STATUS_REJECTED"]);
const MAX_DEPTH = 8;

interface VendorError {
  name?: unknown;
  code?: unknown;
  statusCode?: unknown;
  cause?: unknown;
  message?: unknown;
  activityId?: unknown;
  activityStatus?: unknown;
}

function asVendorError(error: unknown): VendorError | undefined {
  return typeof error === "object" && error !== null ? (error as VendorError) : undefined;
}

function isTurnkeyError(error: VendorError): boolean {
  return error.name === "TurnkeyError" || error.name === "TurnkeyNetworkError";
}

/** The HTTP status in a Turnkey error chain, when one carries it. */
function httpStatus(error: unknown, depth = 0): number | undefined {
  const vendor = asVendorError(error);
  if (!vendor || depth > MAX_DEPTH) return undefined;
  if (typeof vendor.statusCode === "number") return vendor.statusCode;
  if (vendor.name === "TurnkeyRequestError" && typeof vendor.code === "number") {
    return grpcToHttp(vendor.code);
  }
  if (vendor instanceof Error && !isTurnkeyError(vendor)) {
    const match = /^(\d{3}) /.exec(vendor.message);
    if (match) return Number(match[1]);
  }
  return httpStatus(vendor.cause, depth + 1);
}

function grpcToHttp(code: number): number | undefined {
  switch (code) {
    case GRPC_INVALID_ARGUMENT:
      return 400;
    case GRPC_UNAUTHENTICATED:
      return 401;
    case GRPC_PERMISSION_DENIED:
      return 403;
    case GRPC_DEADLINE_EXCEEDED:
      return 408;
    case GRPC_RESOURCE_EXHAUSTED:
      return 429;
    case GRPC_INTERNAL:
      return 500;
    case GRPC_UNAVAILABLE:
      return 503;
    default:
      return undefined;
  }
}

function codesInChain(error: unknown): string[] {
  const codes: string[] = [];
  let current = asVendorError(error);
  for (let depth = 0; current && depth <= MAX_DEPTH; depth += 1) {
    if (isTurnkeyError(current) && typeof current.code === "string") codes.push(current.code);
    current = asVendorError(current.cause);
  }
  return codes;
}

/**
 * An OTP rejection (wrong, expired or used code) comes back from the Auth Proxy as a 400/401/403,
 * sometimes wrapped in a 500 whose message embeds the upstream status (`… (status=400)`).
 */
function isRejectedLoginCode(error: unknown): boolean {
  const status = httpStatus(error);
  if (status !== undefined && REJECTED_CODE_STATUSES.has(status)) return true;
  let current = asVendorError(error);
  for (let depth = 0; current && depth <= MAX_DEPTH; depth += 1) {
    const embedded = typeof current.message === "string" ? /status=(\d{3})/.exec(current.message) : null;
    if (embedded && REJECTED_CODE_STATUSES.has(Number(embedded[1]))) return true;
    current = asVendorError(current.cause);
  }
  return false;
}

/** Maps a `@turnkey/core` or rain-api auth error to a `RainError`; `undefined` for anything else. */
export function mapTurnkeyError(error: unknown): RainError | undefined {
  if (error instanceof RainApiAuthError) return error.toRainError();
  const vendor = asVendorError(error);
  if (!vendor) return undefined;

  if (isTurnkeyError(vendor)) {
    const code = typeof vendor.code === "string" ? vendor.code : undefined;
    if (code === "INVALID_OTP_CODE") return new RainError.InvalidLoginCode();
    if (code === "VERIFY_OTP_ERROR" && isRejectedLoginCode(vendor.cause))
      return new RainError.InvalidLoginCode();
    if (code && SESSION_CODES.has(code)) return new RainError.TokenExpired();
    if (code && CANCEL_CODES.has(code)) return new RainError.UserRejected(error);
    if (code === "FORBIDDEN") return new RainError.Unauthorized("Turnkey rejected the request (HTTP 403)");
    if (code && NETWORK_CODES.has(code)) return new RainError.NetworkError(`Turnkey: ${code}`, error);
    if (code && MISCONFIGURED_CODES.has(code)) return new RainError.InternalError(`Turnkey: ${code}`, error);
    if (typeof vendor.statusCode === "number") return fromStatus(vendor.statusCode, error, true);
    const status = httpStatus(vendor.cause);
    if (status === 401 || status === 403) return fromStatus(status, error, false);
    if (vendor.cause !== undefined) {
      const inner = RainError.from(vendor.cause);
      return inner.kind === "providerError" ? new RainError.ProviderError(error) : inner;
    }
    return RainError.fromVendorError(error) ?? new RainError.ProviderError(error);
  }

  if (vendor.name === "TurnkeyRequestError" && typeof vendor.code === "number") {
    const status = grpcToHttp(vendor.code);
    if (status === 401 || status === 403) return fromStatus(status, error, false);
    if (status === 408 || status === 503) return new RainError.NetworkError(`Turnkey: HTTP ${status}`, error);
    return RainError.fromVendorError(error) ?? new RainError.ProviderError(error);
  }

  if (vendor.name === "TurnkeyActivityError" || vendor.name === "TurnkeyActivityConsensusNeededError") {
    return RainError.fromVendorError(error) ?? new RainError.ProviderError(error);
  }
  return undefined;
}

function fromStatus(status: number, error: unknown, network: boolean): RainError {
  if (status === 401) return new RainError.TokenExpired();
  if (status === 403) return new RainError.Unauthorized("Turnkey rejected the request (HTTP 403)");
  return network
    ? new RainError.NetworkError(`Turnkey: HTTP ${status}`, error)
    : new RainError.ProviderError(error);
}

/** The session was rejected: worth one refresh-and-retry. */
export function isTurnkeyAuthFailure(error: unknown): boolean {
  if (isRainError(error)) return error.kind === "tokenExpired";
  if (codesInChain(error).some((code) => code === "SESSION_EXPIRED")) return true;
  return httpStatus(error) === 401;
}

export function isTurnkeyRefusal(error: unknown): boolean {
  const status = httpStatus(error);
  if (status !== undefined) return status >= 400 && status <= 499 && status !== 408 && status !== 429;
  let current = asVendorError(error);
  for (let depth = 0; current && depth <= MAX_DEPTH; depth += 1) {
    if (current.name === "TurnkeyRequestError") {
      return typeof current.code === "number" && REFUSED_GRPC_CODES.has(current.code);
    }
    current = asVendorError(current.cause);
  }
  return false;
}

export function turnkeySendFailure(error: unknown): unknown {
  const rejectedSession = isTurnkeyAuthFailure(error);
  if (isRainError(error) && !rejectedSession) return error;
  const vendor = asVendorError(error);
  if (vendor?.name === "TurnkeyActivityError" || vendor?.name === "TurnkeyActivityConsensusNeededError") {
    const settled = SETTLED_ACTIVITY_STATUSES.has(String(vendor.activityStatus));
    return settled || typeof vendor.activityId !== "string"
      ? error
      : new RainError.TransactionPending(vendor.activityId);
  }
  const status = httpStatus(error);
  const mayFollowAcceptance = rejectedSession || (status !== undefined && MAY_FOLLOW_ACCEPTANCE.has(status));
  if (isTurnkeyRefusal(error) && !mayFollowAcceptance) return error;
  const reason = status !== undefined ? `HTTP ${status}` : String((vendor?.message as string) ?? error);
  return new RainError.TransactionOutcomeUnknown(
    `Wallet backend did not return the send activity; the send may still land: ${reason.slice(0, 300)}`,
  );
}

/** A failure worth retrying for an idempotent call. */
export function isTurnkeyTransient(error: unknown): boolean {
  if (isRainError(error)) return error.kind === "networkError";
  if (codesInChain(error).some((code) => NETWORK_CODES.has(code))) return true;
  const status = httpStatus(error);
  if (status !== undefined) return status === 408 || status === 429 || (status >= 500 && status <= 599);
  let current = asVendorError(error);
  for (let depth = 0; current && depth <= MAX_DEPTH; depth += 1) {
    if (current instanceof TypeError && /fetch|network|load failed/i.test(current.message)) return true;
    current = asVendorError(current.cause);
  }
  return false;
}

let registered = false;

/** Registers {@link mapTurnkeyError} with core once per module instance. */
export function registerTurnkeyErrorMapping(): void {
  if (registered) return;
  registered = true;
  RainError.registerErrorMapper(mapTurnkeyError);
}
