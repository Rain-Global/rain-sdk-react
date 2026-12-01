import { RainError } from "@rainxyz/core";

export interface RainApiOtpChallenge {
  readonly otpId: string;
  readonly otpEncryptionTargetBundle: string;
}

export interface RainApiClientSignature {
  readonly publicKey: string;
  readonly scheme: "CLIENT_SIGNATURE_SCHEME_API_P256";
  readonly message: string;
  readonly signature: string;
}

export interface RainApiPasskeyAttestation {
  readonly challenge: string;
  readonly attestation: {
    readonly credentialId: string;
    readonly clientDataJson: string;
    readonly attestationObject: string;
    readonly transports: readonly string[];
  };
  readonly publicKey: string;
}

/** The account's other contact, masked by rain-api for display. */
export interface RainApiMaskedContact {
  readonly type: "email" | "phone";
  readonly masked: string;
}

/**
 * A verified code. `secondCodeRequired`: the account needs a code from its other contact too; rain-api
 * keeps the verification token and returns the login message for the device key to sign instead.
 */
export type RainApiOtpVerification =
  | {
      readonly type: "verified";
      readonly verificationToken: string;
      /** The wallet this tenant saved for the contact; `null` when none, or on rain-api builds that omit it. */
      readonly walletSubOrganizationId: string | null;
    }
  | {
      readonly type: "secondCodeRequired";
      readonly contact: RainApiMaskedContact;
      readonly clientSignatureMessage: string;
    };

export interface RainApiLogin {
  /** The Turnkey session JWT. */
  readonly sessionToken: string;
  readonly expiresAt: string;
  /** The account's sub-organization id. */
  readonly providerUserId: string;
  /** Lowercase. */
  readonly walletAddress: string;
  readonly solanaAddress: string;
}

export type RainApiAuthErrorKind =
  /** 400 "Invalid or expired code": the user can retype it. */
  | "invalidCode"
  /** Any other 400: the verification is unusable; start a new attempt. */
  | "verificationFailed"
  /** 401: the wallet auth token expired, was revoked or is malformed. */
  | "tokenRejected"
  /** 403, or 401 "Invalid tenant": the tenant cannot use embedded wallets; a new token won't help. */
  | "forbidden"
  /** 404 on login: this tenant has no wallet for the contact. */
  | "noWallet"
  /** 409: token already used, signup in progress, or the passkey already has a wallet. */
  | "conflict"
  | "rateLimited"
  | "serverError"
  | "other";

/** A refusal from a rain-api embedded-wallet endpoint, classified from `{ statusCode, error, message }`. */
export class RainApiAuthError extends Error {
  constructor(
    readonly kind: RainApiAuthErrorKind,
    readonly statusCode: number,
    readonly serverMessage: string,
  ) {
    super(`Rain API auth failed (HTTP ${statusCode}, ${kind}): ${serverMessage}`);
    this.name = "RainApiAuthError";
  }

  static classify(statusCode: number, serverMessage: string): RainApiAuthError {
    const text = serverMessage.toLowerCase();
    return new RainApiAuthError(kindOf(statusCode, text), statusCode, serverMessage);
  }

  toRainError(): RainError {
    switch (this.kind) {
      case "invalidCode":
        return new RainError.InvalidLoginCode();
      case "tokenRejected":
        return new RainError.Unauthorized(
          `Rain rejected the wallet auth token (HTTP ${this.statusCode}): ${this.serverMessage}`,
        );
      case "forbidden":
        return new RainError.Unauthorized(
          `Rain refused embedded-wallet auth for this tenant (HTTP ${this.statusCode}): ${this.serverMessage}`,
        );
      default:
        return new RainError.ProviderError(this);
    }
  }
}

function kindOf(statusCode: number, text: string): RainApiAuthErrorKind {
  // /otp/init answers "This contact can't receive a code" with a 400 too, so match the whole phrase.
  if (statusCode === 400)
    return text.includes("invalid or expired code") ? "invalidCode" : "verificationFailed";
  if (statusCode === 401) return text.includes("invalid tenant") ? "forbidden" : "tokenRejected";
  if (statusCode === 403) return "forbidden";
  if (statusCode === 404) return "noWallet";
  if (statusCode === 409) return "conflict";
  if (statusCode === 429) return "rateLimited";
  if (statusCode >= 500 && statusCode <= 599) return "serverError";
  return "other";
}

const BASE_PATH = "/v1/issuing/embedded-wallets";
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_MESSAGE_CHARS = 200;

export interface RainApiAuthBackendOptions {
  baseUrl: string;
  fetchFn?: typeof fetch | undefined;
  timeoutMs?: number | undefined;
}

/**
 * The device calls of rain-api's embedded-wallet auth, each under a host-minted wallet auth token
 * (`wat_…`) sent as a bearer. The token carries the contact, so no call sends one.
 */
export class RainApiAuthBackend {
  readonly #baseUrl: string;
  readonly #fetchFn: typeof fetch | undefined;
  readonly #timeoutMs: number;

  constructor(options: RainApiAuthBackendOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.#fetchFn = options.fetchFn;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async initOtp(token: string): Promise<RainApiOtpChallenge> {
    const body = await this.#post("/otp/init", token, undefined);
    return {
      otpId: requireString(body, "otpId", "/otp/init"),
      otpEncryptionTargetBundle: requireString(body, "otpEncryptionTargetBundle", "/otp/init"),
    };
  }

  /** The verification token carries the public key the code was encrypted to. */
  async verifyOtp(token: string, otpId: string, encryptedOtpBundle: string): Promise<RainApiOtpVerification> {
    const body = await this.#post("/otp/verify", token, { otpId, encryptedOtpBundle });
    const second = body.secondCodeRequired;
    if (typeof second !== "object" || second === null) {
      const owner = body.walletSubOrganizationId;
      return {
        type: "verified",
        verificationToken: requireString(body, "verificationToken", "/otp/verify"),
        walletSubOrganizationId: typeof owner === "string" && owner ? owner : null,
      };
    }
    const contact = second as Record<string, unknown>;
    const contactType = requireString(contact, "contactType", "/otp/verify");
    if (contactType !== "email" && contactType !== "phone") {
      throw new RainError.InternalError("Rain API /otp/verify answered with an unknown contactType");
    }
    return {
      type: "secondCodeRequired",
      contact: { type: contactType, masked: requireString(contact, "maskedContact", "/otp/verify") },
      clientSignatureMessage: requireString(body, "clientSignatureMessage", "/otp/verify"),
    };
  }

  /** Verifies the second code of a two-code login and starts the session; uses up the wallet auth token. */
  async verifySecondOtp(
    token: string,
    otpId: string,
    encryptedOtpBundle: string,
    clientSignature: RainApiClientSignature,
  ): Promise<RainApiLogin> {
    const path = "/otp/verify";
    return loginOf(await this.#post(path, token, { otpId, encryptedOtpBundle, clientSignature }), path);
  }

  /** Idempotent; returns the account's sub-organization id and starts no session. */
  async signup(
    token: string,
    verificationToken: string,
    clientSignature: RainApiClientSignature,
  ): Promise<string> {
    const body = await this.#post("/signup", token, { verificationToken, clientSignature });
    return requireString(body, "subOrganizationId", "/signup");
  }

  /** Uses up the wallet auth token. */
  async login(
    token: string,
    verificationToken: string,
    clientSignature: RainApiClientSignature,
    subOrganizationId?: string,
  ): Promise<RainApiLogin> {
    const body = await this.#post("/login", token, {
      verificationToken,
      clientSignature,
      ...(subOrganizationId ? { subOrganizationId } : {}),
    });
    return loginOf(body, "/login");
  }

  /** Needs a contact-less token, which it uses up; returns the new sub-organization id. */
  async signupPasskey(token: string, passkey: RainApiPasskeyAttestation): Promise<string> {
    const body = await this.#post("/signup/passkey", token, passkey);
    return requireString(body, "subOrganizationId", "/signup/passkey");
  }

  async #post(path: string, token: string, body: object | undefined): Promise<Record<string, unknown>> {
    const fetchFn = this.#fetchFn ?? globalThis.fetch;
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let response: Response;
    try {
      response = await fetchFn(`${this.#baseUrl}${BASE_PATH}${path}`, {
        method: "POST",
        redirect: "error",
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error) {
      throw new RainError.NetworkError(`Rain API ${path} unreachable`, error);
    }
    const text = await response.text().catch(() => "");
    if (!response.ok) throw RainApiAuthError.classify(response.status, errorMessage(text));
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === "object" && parsed !== null) return parsed as Record<string, unknown>;
    } catch {}
    throw new RainError.InternalError(`Rain API ${path} answered with an unreadable body`);
  }
}

function errorMessage(text: string): string {
  try {
    const parsed: unknown = JSON.parse(text);
    const message = (parsed as { message?: unknown } | null)?.message;
    if (typeof message === "string") return message;
  } catch {}
  return text.slice(0, MAX_MESSAGE_CHARS);
}

function loginOf(body: Record<string, unknown>, path: string): RainApiLogin {
  return {
    sessionToken: requireString(body, "sessionToken", path),
    expiresAt: requireString(body, "expiresAt", path),
    providerUserId: requireString(body, "providerUserId", path),
    walletAddress: requireString(body, "walletAddress", path),
    solanaAddress: requireString(body, "solanaAddress", path),
  };
}

function requireString(body: Record<string, unknown>, field: string, path: string): string {
  const value = body[field];
  if (typeof value !== "string" || value === "") {
    throw new RainError.InternalError(`Rain API ${path} answered without ${field}`);
  }
  return value;
}
