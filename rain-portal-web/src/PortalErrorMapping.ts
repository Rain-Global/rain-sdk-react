import { RainError } from "@rainxyz/core";

// PortalMpcError codes: InvalidApiKey, and the session-token rejection.
const AUTH_CODES = new Set([202, 320]);
const EXECUTION_REVERTED = 3;
const TRANSIENT_STATUS = /^(5\d\d|408|429)\b|\bstatus(?: code)?:? (5\d\d|408|429)\b/i;

interface VendorError {
  name?: unknown;
  code?: unknown;
  message?: unknown;
}

function asVendorError(error: unknown): VendorError | undefined {
  return typeof error === "object" && error !== null ? (error as VendorError) : undefined;
}

/** `TokenExpired` for a rejected session token or API key; `undefined` for anything else. */
export function mapPortalAuth(error: unknown): RainError | undefined {
  const vendor = asVendorError(error);
  if (!vendor) return undefined;
  if (vendor.name === "PortalCredentialError") return new RainError.TokenExpired();
  if (typeof vendor.code === "number" && AUTH_CODES.has(vendor.code)) return new RainError.TokenExpired();
  return undefined;
}

/** HTTP 5xx, 408 or 429 in a Portal error's message. */
export function isTransientPortalError(error: unknown): boolean {
  const message = asVendorError(error)?.message;
  return typeof message === "string" && TRANSIENT_STATUS.test(message);
}

function mapPortalError(error: unknown): RainError | undefined {
  const auth = mapPortalAuth(error);
  if (auth) return auth;
  if (asVendorError(error)?.code === EXECUTION_REVERTED)
    return new RainError.TransactionSimulationFailed(error);
  return undefined;
}

let registered = false;

export function registerPortalErrorMapping(): void {
  if (registered) return;
  registered = true;
  RainError.registerErrorMapper(mapPortalError);
}
