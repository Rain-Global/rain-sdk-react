import { type ProviderSessionState, RainError, type Subscribable } from "@rainxyz/core";
import type { SessionCoordinator } from "@rainxyz/core/adapter";
import type { TurnkeyClient } from "@turnkey/core";
import type { TurnkeyClientLike, TurnkeySessionInfo } from "../TurnkeyClientLike";
import { isTurnkeyRefusal } from "../TurnkeyErrorMapping";
import {
  type RainApiAuthBackend,
  RainApiAuthError,
  type RainApiClientSignature,
  type RainApiLogin,
  type RainApiMaskedContact,
  type RainApiOtpChallenge,
  type RainApiOtpVerification,
} from "./RainApiAuthBackend";
import type { SessionSync, SessionSyncEvent } from "./SessionSync";
import { type CanonicalContact, canonicalContact, type TurnkeyLoginContact } from "./TurnkeyLoginContact";

/** Where managed authentication stands. Exhaustive. */
export type TurnkeyAuthState = "loading" | "authenticated" | "unauthenticated";

/** The account's other contact, masked by Rain for display. */
export type TurnkeyMaskedContact = RainApiMaskedContact;

/** How a confirmed login code ended. `secondCodeRequired`: send and confirm a code from `contact` too. */
export type TurnkeyLoginOutcome =
  | { readonly type: "signedIn" }
  | { readonly type: "secondCodeRequired"; readonly contact: TurnkeyMaskedContact };

export type ManagedTurnkeyClient = TurnkeyClientLike &
  Pick<
    TurnkeyClient,
    | "createApiKeyPair"
    | "deleteApiKeyPair"
    | "signWithApiKey"
    | "storeSession"
    | "createPasskey"
    | "loginWithPasskey"
    | "addPasskey"
    | "createWallet"
    | "createWalletAccounts"
    | "logout"
    | "clearUnusedKeyPairs"
    | "overrideApiKeyStamper"
  > & {
    readonly httpClient: TurnkeyClientLike["httpClient"] &
      Pick<TurnkeyClient["httpClient"], "updateUserEmail" | "updateUserPhoneNumber" | "stampLogin">;
  };

export interface WalletAccountSpec {
  readonly curve: "CURVE_SECP256K1" | "CURVE_ED25519";
  readonly pathFormat: "PATH_FORMAT_BIP32";
  readonly path: string;
  readonly addressFormat: "ADDRESS_FORMAT_ETHEREUM" | "ADDRESS_FORMAT_SOLANA";
}

/** One seed per account: the Ethereum and Solana accounts at the standard first-index paths. */
export const ETHEREUM_ACCOUNT: WalletAccountSpec = {
  curve: "CURVE_SECP256K1",
  pathFormat: "PATH_FORMAT_BIP32",
  path: "m/44'/60'/0'/0/0",
  addressFormat: "ADDRESS_FORMAT_ETHEREUM",
};
export const SOLANA_ACCOUNT: WalletAccountSpec = {
  curve: "CURVE_ED25519",
  pathFormat: "PATH_FORMAT_BIP32",
  path: "m/44'/501'/0'/0'",
  addressFormat: "ADDRESS_FORMAT_SOLANA",
};
const WALLET_NAME = "Wallet";
const ONE_SEED = [ETHEREUM_ACCOUNT, SOLANA_ACCOUNT] as const;
const MIN_REMAINING_SECONDS = 30;
const CONTACT_OWNED_ELSEWHERE = "This contact belongs to another account";

/** A wallet auth token and the contact it was minted for (`null`: contact-less, passkey signup only). */
interface TokenHolder {
  readonly contact: CanonicalContact | null;
  token: string;
}

interface Pending extends TokenHolder {
  readonly contact: CanonicalContact;
  readonly challenge: RainApiOtpChallenge;
}

/** A two-code login past its first code. rain-api issues the session to `publicKey`, so it lives until the attempt ends. */
interface PendingSecond {
  readonly token: string;
  readonly publicKey: string;
  readonly clientSignature: RainApiClientSignature;
  challenge: RainApiOtpChallenge | undefined;
}

export interface ManagedTurnkeyAuthDeps {
  client: () => Promise<ManagedTurnkeyClient>;
  backend: RainApiAuthBackend;
  authToken: (contact: CanonicalContact | null) => Promise<string>;
  encryptOtpCode: (code: string, targetBundle: string, publicKey: string) => Promise<string>;
  sessions: SessionCoordinator<TurnkeySessionInfo>;
  sync: SessionSync;
  passkeyDomain: string | undefined;
  hostname: () => string | undefined;
  nowSeconds?: () => number;
}

function authStateOf(state: ProviderSessionState): TurnkeyAuthState {
  if (state.status === "loading") return "loading";
  return state.status === "active" ? "authenticated" : "unauthenticated";
}

async function mapped<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    throw RainError.from(error);
  }
}

function isAuthError(error: unknown, kind: RainApiAuthError["kind"]): boolean {
  return error instanceof RainApiAuthError && error.kind === kind;
}

async function clientSignature(
  client: ManagedTurnkeyClient,
  bundle: { message: string; publicKey: string },
): Promise<RainApiClientSignature> {
  const signature = await client.signWithApiKey(bundle);
  return {
    publicKey: bundle.publicKey,
    scheme: "CLIENT_SIGNATURE_SCHEME_API_P256",
    message: bundle.message,
    signature,
  };
}

async function loginWithDeviceKey(
  client: ManagedTurnkeyClient,
  deviceKey: string,
  organizationId: string,
): Promise<boolean> {
  const sessionKey = await client.createApiKeyPair();
  let signedIn = false;
  try {
    await client.overrideApiKeyStamper({ temporaryPublicKey: deviceKey });
    const { session } = await client.httpClient.stampLogin({ publicKey: sessionKey, organizationId });
    if (session) {
      await client.storeSession({ sessionToken: session });
      signedIn = true;
    }
  } catch (error) {
    if (!isTurnkeyRefusal(error)) throw error;
  } finally {
    if (!signedIn) await client.deleteApiKeyPair({ publicKey: sessionKey }).catch(() => undefined);
    await client.overrideApiKeyStamper({ temporaryPublicKey: "" }).catch(() => undefined);
  }
  return signedIn;
}

function requireLoginMessageFor(message: string, publicKey: string): void {
  let isLogin = false;
  try {
    const parsed = JSON.parse(message);
    isLogin = parsed.type === "USAGE_TYPE_LOGIN" && parsed.login.publicKey === publicKey;
  } catch {}
  if (!isLogin) {
    throw new RainError.InternalError(
      "Rain API otp/verify: the message to sign is not a login for this device's key; request a new login code",
    );
  }
}

/**
 * Login codes, passkeys, contact attach, logout and one-seed provisioning for managed Turnkey.
 * Code send, code verify, signup and login go through rain-api under a host-minted wallet auth
 * token; the device holds the session key and signs the client signatures. Everything after login
 * is device to Turnkey.
 */
export class ManagedTurnkeyAuth {
  readonly #deps: ManagedTurnkeyAuthDeps;
  readonly #now: () => number;
  #pendingLogin: Pending | undefined;
  #pendingContact: Pending | undefined;
  #pendingSecond: PendingSecond | undefined;

  constructor(deps: ManagedTurnkeyAuthDeps) {
    this.#deps = deps;
    this.#now = deps.nowSeconds ?? (() => Date.now() / 1000);
  }

  currentAuthState(): TurnkeyAuthState {
    return authStateOf(this.#deps.sessions.currentState());
  }

  get authState(): Subscribable<TurnkeyAuthState> {
    const sessions = this.#deps.sessions;
    return {
      subscribe(listener) {
        let last: TurnkeyAuthState | undefined;
        return sessions.sessionState.subscribe((state) => {
          const next = authStateOf(state);
          if (next === last) return;
          last = next;
          listener(next);
        });
      },
    };
  }

  hasActiveSession(): boolean {
    const state = this.#deps.sessions.currentState();
    return state.status === "active" && state.expiresAtEpochSeconds > this.#now() + MIN_REMAINING_SECONDS;
  }

  async awaitSessionRestore(timeoutMs: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const restored = this.#deps.sessions.sync().then(
      () => true,
      () => false,
    );
    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    });
    const settled = await Promise.race([restored, timedOut]);
    clearTimeout(timer);
    if (settled && this.hasActiveSession()) await this.#ensureWallets().catch(() => undefined);
  }

  async sendLoginCode(contact: TurnkeyLoginContact): Promise<void> {
    const canonical = canonicalContact(contact);
    await this.#discardSecond();
    await this.#deps
      .client()
      .then((client) => client.clearUnusedKeyPairs())
      .catch(() => undefined);
    this.#pendingLogin = await this.#sendCode(canonical);
  }

  async confirmLoginCode(code: string): Promise<TurnkeyLoginOutcome> {
    const pending = this.#pendingLogin;
    if (!pending) throw new RainError.InvalidConfig("No login code was requested; call sendLoginCode first");
    return mapped(async () => {
      const client = await this.#deps.client();
      const publicKey = await client.createApiKeyPair();
      try {
        const verification = await this.#verify(pending, code, publicKey);
        this.#pendingLogin = undefined;
        if (verification.type === "secondCodeRequired") {
          requireLoginMessageFor(verification.clientSignatureMessage, publicKey);
          this.#pendingSecond = {
            token: pending.token,
            publicKey,
            clientSignature: await clientSignature(client, {
              message: verification.clientSignatureMessage,
              publicKey,
            }),
            challenge: undefined,
          };
          return { type: "secondCodeRequired", contact: verification.contact };
        }
        const session = await this.#loginOrSignUp(client, pending, verification.verificationToken);
        await client.storeSession({ sessionToken: session.sessionToken });
      } catch (error) {
        await client.deleteApiKeyPair({ publicKey }).catch(() => undefined);
        throw error;
      }
      await this.#signedIn();
      return { type: "signedIn" };
    });
  }

  /** The token is never renewed mid-attempt: rain-api keeps the first code's verification under it. */
  async sendSecondLoginCode(): Promise<void> {
    const second = this.#pendingSecond;
    if (!second) {
      throw new RainError.InvalidConfig("No second login code is pending; call confirmLoginCode first");
    }
    await mapped(async () => {
      try {
        second.challenge = await this.#deps.backend.initOtp(second.token);
      } catch (error) {
        await this.#endSecondOnRefusal(second, error);
        throw error;
      }
    });
  }

  async confirmSecondLoginCode(code: string): Promise<void> {
    const second = this.#pendingSecond;
    const challenge = second?.challenge;
    if (!second || !challenge) {
      throw new RainError.InvalidConfig("No second login code was sent; call sendSecondLoginCode first");
    }
    await mapped(async () => {
      const client = await this.#deps.client();
      let session: RainApiLogin;
      try {
        const encrypted = await this.#deps.encryptOtpCode(
          code,
          challenge.otpEncryptionTargetBundle,
          second.publicKey,
        );
        session = await this.#deps.backend.verifySecondOtp(
          second.token,
          challenge.otpId,
          encrypted,
          second.clientSignature,
        );
      } catch (error) {
        await this.#endSecondOnRefusal(second, error);
        throw error;
      }
      this.#pendingSecond = undefined;
      await client.storeSession({ sessionToken: session.sessionToken });
      await this.#signedIn();
    });
  }

  async loginWithPasskey(): Promise<void> {
    this.#requirePasskeyDomain();
    await this.#refuseOverLiveSession();
    await mapped(async () => {
      await (await this.#deps.client()).loginWithPasskey();
      await this.#signedIn();
    });
  }

  /** The device key registered at signup signs the first login; the passkey is the fallback. */
  async signUpWithPasskey(): Promise<void> {
    this.#requirePasskeyDomain();
    await this.#refuseOverLiveSession();
    await mapped(async () => {
      const client = await this.#deps.client();
      const passkey = await client.createPasskey({});
      const publicKey = await client.createApiKeyPair();
      try {
        const holder: TokenHolder = { contact: null, token: await this.#mintToken(null) };
        const organizationId = await this.#withToken(holder, (token) =>
          this.#deps.backend.signupPasskey(token, {
            challenge: passkey.encodedChallenge,
            attestation: passkey.attestation,
            publicKey,
          }),
        );
        if (!(await loginWithDeviceKey(client, publicKey, organizationId))) {
          await client.loginWithPasskey({ organizationId });
        }
      } finally {
        await client.deleteApiKeyPair({ publicKey }).catch(() => undefined);
      }
      await this.#signedIn();
    });
  }

  async addPasskey(): Promise<void> {
    this.#requirePasskeyDomain();
    const client = await mapped(() => this.#deps.client());
    await mapped(() => this.#deps.sessions.executeWrite(() => client.addPasskey()));
  }

  async sendContactVerificationCode(contact: TurnkeyLoginContact): Promise<void> {
    await this.#requireLiveSession();
    this.#pendingContact = await this.#sendCode(canonicalContact(contact));
  }

  async confirmContactVerification(code: string): Promise<void> {
    const pending = this.#pendingContact;
    if (!pending) {
      throw new RainError.InvalidConfig(
        "No verification code was requested; call sendContactVerificationCode first",
      );
    }
    await mapped(async () => {
      const client = await this.#deps.client();
      const publicKey = await client.createApiKeyPair();
      try {
        const verification = await this.#verify(pending, code, publicKey);
        this.#pendingContact = undefined;
        if (verification.type !== "verified") throw new RainError.Unauthorized(CONTACT_OWNED_ELSEWHERE);
        const { verificationToken, walletSubOrganizationId } = verification;
        const { kind, value } = pending.contact;
        await this.#deps.sessions.executeWrite(async ({ userId, organizationId }) => {
          if (walletSubOrganizationId && walletSubOrganizationId !== organizationId) {
            throw new RainError.Unauthorized(CONTACT_OWNED_ELSEWHERE);
          }
          const result =
            kind === "email"
              ? await client.httpClient.updateUserEmail({
                  organizationId,
                  userId,
                  userEmail: value,
                  verificationToken,
                })
              : await client.httpClient.updateUserPhoneNumber({
                  organizationId,
                  userId,
                  userPhoneNumber: value,
                  verificationToken,
                });
          if (!result?.userId) {
            throw new RainError.ProviderError(new Error("Turnkey did not confirm the contact update"));
          }
        });
      } finally {
        await client.deleteApiKeyPair({ publicKey }).catch(() => undefined);
      }
    });
  }

  /** Full logout in every tab. A no-op without a session; never fires `onSessionExpired`. */
  async logout(): Promise<void> {
    this.reset();
    await mapped(async () => {
      const client = await this.#deps.client();
      if (await client.getSession()) await client.logout();
    });
    this.#deps.sessions.noteSignedOut();
    this.#deps.sync.post("signedOut");
  }

  onSyncEvent(event: SessionSyncEvent): void {
    if (event === "signedOut") {
      this.reset();
      this.#deps.sessions.noteSignedOut();
    } else {
      if (event === "signedIn") this.reset();
      void this.#deps.sessions.sync();
    }
  }

  reset(): void {
    this.#pendingLogin = undefined;
    this.#pendingContact = undefined;
    void this.#discardSecond();
  }

  async #endSecondOnRefusal(second: PendingSecond, error: unknown): Promise<void> {
    if (error instanceof RainApiAuthError && error.kind !== "invalidCode") await this.#discardSecond(second);
  }

  async #discardSecond(second = this.#pendingSecond): Promise<void> {
    if (!second) return;
    if (this.#pendingSecond === second) this.#pendingSecond = undefined;
    await this.#deps
      .client()
      .then((client) => client.deleteApiKeyPair({ publicKey: second.publicKey }))
      .catch(() => undefined);
  }

  async #sendCode(contact: CanonicalContact): Promise<Pending> {
    return mapped(async () => {
      const holder: TokenHolder = { contact, token: await this.#mintToken(contact) };
      const challenge = await this.#withToken(holder, (token) => this.#deps.backend.initOtp(token));
      return { contact, token: holder.token, challenge };
    });
  }

  /** Encrypts the code to the enclave together with `publicKey`, which the verification token then carries. */
  async #verify(pending: Pending, code: string, publicKey: string): Promise<RainApiOtpVerification> {
    const { otpId, otpEncryptionTargetBundle } = pending.challenge;
    const encrypted = await this.#deps.encryptOtpCode(code, otpEncryptionTargetBundle, publicKey);
    return this.#withToken(pending, (token) => this.#deps.backend.verifyOtp(token, otpId, encrypted));
  }

  /** Login, or on a 404 signup then login on the same token and verification token. */
  async #loginOrSignUp(
    client: ManagedTurnkeyClient,
    pending: Pending,
    verificationToken: string,
  ): Promise<RainApiLogin> {
    const vendor = await import("@turnkey/core");
    const backend = this.#deps.backend;
    const login = await clientSignature(
      client,
      vendor.getClientSignatureMessageForLogin({ verificationToken }),
    );
    try {
      return await this.#withToken(pending, (token) => backend.login(token, verificationToken, login));
    } catch (error) {
      if (!isAuthError(error, "noWallet")) throw error;
    }
    const { kind, value } = pending.contact;
    const signup = await clientSignature(
      client,
      vendor.getClientSignatureMessageForSignup({
        verificationToken,
        ...(kind === "email" ? { email: value } : { phoneNumber: value }),
        apiKeys: [],
        authenticators: [],
        oauthProviders: [],
      }),
    );
    const subOrganizationId = await this.#withToken(pending, (token) =>
      backend.signup(token, verificationToken, signup),
    );
    return this.#withToken(pending, (token) =>
      backend.login(token, verificationToken, login, subOrganizationId),
    );
  }

  /** Runs `call` under the holder's token; a rejected token is minted again once. */
  async #withToken<T>(holder: TokenHolder, call: (token: string) => Promise<T>): Promise<T> {
    try {
      return await call(holder.token);
    } catch (error) {
      if (!isAuthError(error, "tokenRejected")) throw error;
    }
    holder.token = await this.#mintToken(holder.contact);
    return call(holder.token);
  }

  async #mintToken(contact: CanonicalContact | null): Promise<string> {
    const token = await this.#deps.authToken(contact);
    if (typeof token !== "string" || !token.trim()) {
      throw new RainError.InvalidConfig("authTokenProvider returned no wallet auth token");
    }
    return token.trim();
  }

  async #signedIn(): Promise<void> {
    this.reset();
    await this.#deps.sessions.sync();
    this.#deps.sync.post("signedIn");
    await this.#ensureWallets();
  }

  /** Backfills a missing Ethereum or Solana account from the existing seed; never a second seed. */
  async #ensureWallets(): Promise<void> {
    const client = await this.#deps.client();
    const wallets = await client.fetchWallets();
    if (wallets.length === 0) {
      await client.createWallet({ walletName: WALLET_NAME, accounts: [...ONE_SEED], mnemonicLength: 12 });
      return;
    }
    const formats = new Set<string>(wallets.flatMap((w) => w.accounts.map((a) => a.addressFormat)));
    const missing = ONE_SEED.filter((account) => !formats.has(account.addressFormat));
    if (missing.length === 0) return;
    const anchor =
      wallets.find((w) => w.accounts.some((a) => a.addressFormat === ETHEREUM_ACCOUNT.addressFormat)) ??
      wallets[0]!;
    await client.createWalletAccounts({ walletId: anchor.walletId, accounts: missing });
  }

  #requirePasskeyDomain(): void {
    const domain = this.#deps.passkeyDomain;
    if (!domain) {
      throw new RainError.InvalidConfig(
        "Passkeys are off: set passkeyDomain to a domain this site is served from",
      );
    }
    const host = this.#deps.hostname();
    if (!host) throw new RainError.InvalidConfig("Passkeys need a browser page; call from a user gesture");
    if (host !== domain && !host.endsWith(`.${domain}`)) {
      throw new RainError.InvalidConfig(
        `passkeyDomain "${domain}" is not this page's host or a parent of it`,
      );
    }
  }

  async #refuseOverLiveSession(): Promise<void> {
    const state = await this.#deps.sessions.sync();
    if (state.status === "active") throw new RainError.InvalidConfig("Already signed in; log out first");
    if (state.status === "expired") {
      await mapped(async () => (await this.#deps.client()).logout());
      this.#deps.sessions.noteSignedOut();
    }
  }

  async #requireLiveSession(): Promise<void> {
    await this.#deps.sessions.sync();
    if (!this.hasActiveSession()) throw new RainError.TokenExpired();
  }
}
