import { RainError } from "@rainxyz/core";

const SESSION_CODES = new Set([
  "attempted_rpc_call_before_logged_in",
  "embedded_wallet_before_logged_in",
  "delegated_actions_before_logged_in",
  "must_be_authenticated",
  "invalid_credentials",
  "missing_or_invalid_privy_account_id",
]);
const NO_WALLET_CODES = new Set(["embedded_wallet_does_not_exist", "embedded_wallet_needs_recovery"]);
const MISCONFIGURED_CODES = new Set(["chain_not_supported", "unsupported_chain_type", "configuration_error"]);
const CANCEL_CODES = new Set(["exited_auth_flow", "mfa_canceled"]);
const TRANSIENT_CODES = new Set(["client_request_timeout", "embedded_wallet_webview_not_loaded"]);

interface VendorError {
  code?: unknown;
  privyErrorCode?: unknown;
  status?: unknown;
}

function codesOf(error: unknown): { codes: string[]; status: number | undefined } {
  if (typeof error !== "object" || error === null) return { codes: [], status: undefined };
  const vendor = error as VendorError;
  const codes = [vendor.code, vendor.privyErrorCode].filter((c): c is string => typeof c === "string");
  const status = codes.length > 0 && typeof vendor.status === "number" ? vendor.status : undefined;
  return { codes, status };
}

/** Classifies Privy's client and API errors; `undefined` for anything Privy did not raise. */
export function mapPrivyError(error: unknown): RainError | undefined {
  const { codes, status } = codesOf(error);
  if (status === 401 || codes.some((c) => SESSION_CODES.has(c))) return new RainError.TokenExpired();
  if (codes.some((c) => CANCEL_CODES.has(c))) return new RainError.UserRejected(error);
  const noWallet = codes.find((c) => NO_WALLET_CODES.has(c));
  if (noWallet) return new RainError.WalletUnavailable(`Privy has no usable embedded wallet (${noWallet})`);
  const misconfigured = codes.find((c) => MISCONFIGURED_CODES.has(c));
  if (misconfigured) return new RainError.InternalError(`Privy: ${misconfigured}`, error);
  return undefined;
}

export function isTransientPrivyError(error: unknown): boolean {
  const { codes, status } = codesOf(error);
  if (status !== undefined) return status === 408 || status === 429 || status >= 500;
  return codes.some((c) => TRANSIENT_CODES.has(c));
}

let registered = false;

export function registerPrivyErrorMapping(): void {
  if (registered) return;
  registered = true;
  RainError.registerErrorMapper(mapPrivyError);
}
