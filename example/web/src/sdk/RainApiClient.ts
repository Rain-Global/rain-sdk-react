import type { RainAdminSignature } from "@rainxyz/core";
import type { RainWalletContact } from "@rainxyz/wallet";
import { SampleLog } from "./SampleLog";

/*
 * Demo purposes only. The Rain issuing API belongs to the host's backend: a program Api-Key must
 * never ship in a client app. This client calls the sandbox API straight from the browser (which
 * allows localhost origins) so the demo needs no server, mirroring the native demos' clients.
 */

/** A user's collateral contract (`GET /v1/issuing/users/{userId}/contracts`). */
export interface CollateralContract {
  readonly id?: string | undefined;
  readonly chainId: number;
  readonly proxyAddress: string;
  readonly controllerAddress: string;
  readonly depositAddress?: string | undefined;
  /** One of these is passed as `adminAddress` when requesting a signature. */
  readonly adminAddresses: readonly string[];
  readonly contractVersion?: number | undefined;
  readonly tokens: readonly CollateralToken[];
}

/** Name, symbol and decimals are not on the wire; the SDK resolves them with `rain.tokenMetadata`. */
export interface CollateralToken {
  readonly address: string;
  /** Whole tokens, not base units. */
  readonly balance: string;
  readonly exchangeRate: number;
  readonly advanceRate: number;
  readonly name?: string | null | undefined;
  readonly symbol?: string | null | undefined;
  readonly decimals?: number | undefined;
}

export type RainApiErrorKind = "unauthorized" | "http" | "signatureNotReady" | "decoding" | "transport";

export class RainApiError extends Error {
  readonly kind: RainApiErrorKind;
  readonly retryAfter: number | undefined;

  constructor(kind: RainApiErrorKind, message: string, retryAfter?: number) {
    super(message);
    this.name = "RainApiError";
    this.kind = kind;
    this.retryAfter = retryAfter;
  }
}

interface ContractDto {
  id?: string;
  chainId?: number;
  controllerAddress?: string;
  proxyAddress?: string;
  depositAddress?: string;
  adminAddresses?: string[];
  contractVersion?: number;
  tokens?: { address?: string; balance?: string; exchangeRate?: number; advanceRate?: number }[];
}

interface WithdrawalSignatureDto {
  status?: string;
  retryAfter?: number;
  signature?: { data?: string; salt?: string };
  expiresAt?: string;
}

const MAX_ERROR_BODY_CHARS = 300;

export class RainApiClient {
  readonly #baseUrl: string;
  readonly #apiKey: string;
  readonly #userId: string;

  constructor(options: { baseUrl: string; apiKey: string; userId: string }) {
    this.#baseUrl = options.baseUrl;
    this.#apiKey = options.apiKey;
    this.#userId = options.userId;
  }

  /** Empty when only wallet auth tokens are wanted. */
  get userId(): string {
    return this.#userId;
  }

  /**
   * What a host's backend does for `RainWalletConfig.authTokenProvider`: a wallet auth token bound
   * to `contact`, or contact-less for passkey signup. Needs an Api-Key with embedded-wallets write.
   */
  async mintWalletAuthToken(contact: RainWalletContact | null): Promise<string> {
    const body = !contact
      ? {}
      : "email" in contact
        ? { contact: { type: "email", value: contact.email } }
        : { contact: { type: "phone", value: contact.phone } };
    const response = await this.#request<{ token?: string }>(
      "/v1/issuing/embedded-wallets/auth-tokens",
      "mint wallet auth token",
      body,
    );
    if (!response.token) throw new RainApiError("decoding", "Wallet auth token response has no token");
    return response.token;
  }

  async fetchCollateralContracts(): Promise<CollateralContract[]> {
    const dtos = await this.#request<ContractDto[]>(
      `/v1/issuing/users/${encodeURIComponent(this.#userId)}/contracts`,
      "fetch contracts",
    );
    if (!Array.isArray(dtos)) throw new RainApiError("decoding", "Contracts response is not a list");
    return dtos.map((dto) => ({
      id: dto.id || undefined,
      chainId: dto.chainId ?? 0,
      proxyAddress: dto.proxyAddress ?? "",
      controllerAddress: dto.controllerAddress ?? "",
      depositAddress: dto.depositAddress || undefined,
      adminAddresses: dto.adminAddresses ?? [],
      contractVersion: dto.contractVersion,
      tokens: (dto.tokens ?? []).map((token) => ({
        address: token.address ?? "",
        balance: token.balance ?? "",
        exchangeRate: token.exchangeRate ?? 0,
        advanceRate: token.advanceRate ?? 0,
      })),
    }));
  }

  /** Rain's authorization for one withdrawal. Throws `signatureNotReady` until Rain has produced it. */
  async fetchAdminSignature(params: {
    chainId: number;
    tokenAddress: string;
    amountBaseUnits: string;
    adminAddress: string;
    recipientAddress: string;
  }): Promise<RainAdminSignature> {
    const query = new URLSearchParams({
      chainId: String(params.chainId),
      token: params.tokenAddress,
      amount: params.amountBaseUnits,
      adminAddress: params.adminAddress,
      recipientAddress: params.recipientAddress,
      isAmountNative: "true",
    });
    const response = await this.#request<WithdrawalSignatureDto>(
      `/v1/issuing/users/${encodeURIComponent(this.#userId)}/signatures/withdrawals?${query}`,
      "fetch withdrawal signature",
    );
    const status = response.status?.trim() ?? "";
    const data = response.signature?.data;
    // "ready" with no signature bytes would only surface later as an on-chain revert.
    if (status.toLowerCase() !== "ready" || !data) {
      const suffix = response.retryAfter ? ` (retry after ${response.retryAfter}s)` : "";
      throw new RainApiError(
        "signatureNotReady",
        `Withdrawal signature not ready: status=${status || "unknown"}${suffix}`,
        response.retryAfter,
      );
    }
    return { salt: response.signature?.salt ?? "", signature: data, expiresAt: response.expiresAt ?? "" };
  }

  async #request<T>(path: string, operation: string, body?: object): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.#baseUrl}${path}`, {
        headers: {
          "Api-Key": this.#apiKey,
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      SampleLog.e("RainApi", `${operation} transport failure`);
      throw new RainApiError("transport", `Rain API request failed: ${(error as Error).message}`);
    }
    if (response.status === 401 || response.status === 403) {
      SampleLog.e("RainApi", `${operation} rejected with ${response.status}`);
      throw new RainApiError("unauthorized", `Rain API rejected the Api-Key (${response.status}).`);
    }
    if (!response.ok) {
      SampleLog.e("RainApi", `${operation} failed with ${response.status}`);
      const body = (await response.text().catch(() => "")).trim().slice(0, MAX_ERROR_BODY_CHARS);
      throw new RainApiError("http", `Rain API error ${response.status}${body ? `: ${body}` : ""}.`);
    }
    try {
      return (await response.json()) as T;
    } catch (error) {
      throw new RainApiError(
        "decoding",
        `Rain API response could not be decoded: ${(error as Error).message}`,
      );
    }
  }
}
