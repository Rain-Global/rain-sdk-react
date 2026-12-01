import {
  type Capability,
  type ProviderContext,
  type ProviderDescriptor,
  ProviderId,
  type ProviderSessionState,
  RainError,
  type SessionPolicyOptions,
  type Subscribable,
  type WalletProvider,
} from "@rainxyz/core";
import type { ManagedTurnkeyProvider } from "@rainxyz/turnkey/internal";
import { createBacking } from "./backing";

/** Where Rain wallet authentication stands. Exhaustive. */
export type RainWalletAuthState = "loading" | "authenticated" | "unauthenticated";

/** The account's other contact, masked by Rain for display (`j•••@gmail.com`, `+1 ••• ••• 4567`). */
export interface RainWalletMaskedContact {
  readonly type: "email" | "phone";
  readonly masked: string;
}

/**
 * How a confirmed login code ended. `secondCodeRequired`: the partner requires both codes for accounts
 * with an email and a phone; send and confirm a code from `contact` to finish signing in. Exhaustive.
 */
export type RainWalletLoginOutcome =
  | { readonly type: "signedIn" }
  | { readonly type: "secondCodeRequired"; readonly contact: RainWalletMaskedContact };

/**
 * Where a one-time code is delivered. Emails are trimmed and lowercased; phone numbers lose spaces,
 * dots, hyphens and parentheses and must then be E.164 (`+15551234567`), or the call throws
 * `InvalidConfig` (RAIN_102).
 */
export type RainWalletContact = { readonly email: string } | { readonly phone: string };

/** Which of the account's two keys to export; both derive from the one seed. */
export type RainWalletKeyAccount = "ethereum" | "solana";

/** The wallet session at the SDK boundary. Exhaustive. */
export type RainWalletSessionState = ProviderSessionState;

/** Expiry, refresh and retry behavior for the session guarding every wallet call. */
export type RainWalletSessionPolicy = SessionPolicyOptions;

/** Where an export frame mounts. */
export interface RainWalletExportFrameOptions {
  /** The element the frame is appended to. The host never sees the exported value. */
  container: HTMLElement;
}

/** A mounted export frame. */
export interface RainWalletExportFrame {
  /** Removes the frame. Idempotent. */
  close(): void;
}

/**
 * The Rain deployment the wallet authenticates through. Each one fixes both the Rain API host and
 * the wallet backend organization, so a sandbox account can never sign into production. Exhaustive.
 */
export type RainWalletEnvironment = { readonly type: "sandbox" } | { readonly type: "production" };

export const RainWalletEnvironment = {
  /** `https://api-dev.rain.xyz`. */
  sandbox: { type: "sandbox" } as RainWalletEnvironment,
  /** `https://api.rain.xyz`. */
  production: { type: "production" } as RainWalletEnvironment,
} as const;

/** The wallet backend identity is embedded in the SDK per environment; the host supplies the environment and its tokens. */
export interface RainWalletConfig {
  /** Defaults to `RainWalletEnvironment.production`. */
  environment?: RainWalletEnvironment | undefined;
  /**
   * Fetches a wallet auth token (`wat_…`) from your backend, which mints it with its Rain Api-Key
   * through `POST /v1/issuing/embedded-wallets/auth-tokens`. The Api-Key must never reach the page.
   * `contact` is the email or phone a code is about to go to, already trimmed and lowercased or
   * E.164: mint the token for exactly that contact. `null` means passkey signup: mint it with no
   * contact. Tokens last 10 minutes; the SDK asks again when Rain rejects one.
   */
  authTokenProvider: (contact: RainWalletContact | null) => Promise<string>;
  /**
   * The passkey relying-party id: this page's hostname or a parent domain of it
   * (`passkeys.example.com` serves `login.passkeys.example.com`). Prefer a domain kept for passkeys
   * over your whole site's domain. Using the domain your mobile apps use shares passkeys across
   * platforms. Unset turns passkeys off (`InvalidConfig`, RAIN_102). `"localhost"` works for local
   * development; those passkeys never carry over to a real domain.
   */
  passkeyDomain?: string | null | undefined;
  /**
   * Sponsor every send on a chain the wallet backend broadcasts on (default true): the user needs no
   * native gas token. Fee estimates still quote the on-chain cost.
   */
  sponsorGas?: boolean | undefined;
  /** Out-of-range values throw `InvalidConfig` (RAIN_102) from the constructor. */
  sessionPolicy?: RainWalletSessionPolicy | undefined;
  /** Fires once per session death that cannot be refreshed; never on `logout()`. Re-authenticate here. */
  onSessionExpired?: (() => void) | undefined;
}

const RainWalletBackend = {
  sandbox: {
    organizationId: "63495e45-8e64-42b5-b602-c68f019ca806",
    rainApiBaseUrl: "https://api-dev.rain.xyz",
  },
  production: {
    organizationId: "306c2e82-5ae2-4be6-8b41-1ab0cc6b0ab5",
    rainApiBaseUrl: "https://api.rain.xyz",
  },
} as const;

function backendFor(
  environment: RainWalletEnvironment | undefined,
): (typeof RainWalletBackend)[keyof typeof RainWalletBackend] {
  switch (environment?.type ?? "production") {
    case "sandbox":
      return RainWalletBackend.sandbox;
    case "production":
      return RainWalletBackend.production;
    default:
      throw new RainError.InvalidConfig(
        "environment must be RainWalletEnvironment.sandbox or RainWalletEnvironment.production",
      );
  }
}

/**
 * The Rain wallet. Authentication runs inside the SDK: send a login code (or use a passkey), confirm
 * it, then register the provider and resolve `rain.provider(ProviderId.rain)`. First-time signup and
 * returning login are handled the same way, and every account gets one seed with an EVM and a Solana
 * account. The session is shared by every tab of the origin.
 *
 * ```ts
 * const wallet = new RainProvider({
 *   environment: RainWalletEnvironment.sandbox,
 *   authTokenProvider: (contact) => myBackend.walletAuthToken(contact),
 * });
 * await wallet.awaitSessionRestore();
 * if (!wallet.hasActiveSession()) {
 *   await wallet.sendLoginCode({ email: "user@example.com" });
 *   const outcome = await wallet.confirmLoginCode(code);
 *   if (outcome.type === "secondCodeRequired") {
 *     await wallet.sendSecondLoginCode();
 *     await wallet.confirmSecondLoginCode(secondCode);
 *   }
 * }
 * const rain = await RainSdk.builder().rpcEndpoints({ 8453: url }).register(wallet).build();
 * const client = await rain.provider(ProviderId.rain);
 * ```
 *
 * Cannot be registered alongside the Turnkey provider.
 */
export class RainProvider implements ProviderDescriptor {
  readonly id = ProviderId.rain;
  readonly capabilities: ReadonlySet<Capability>;

  readonly #backing: ManagedTurnkeyProvider;
  #open = true;

  constructor(config: RainWalletConfig) {
    if (!config)
      throw new RainError.InvalidConfig("RainProvider needs a RainWalletConfig with an authTokenProvider");
    const backend = backendFor(config.environment);
    this.#backing = createBacking({
      organizationId: backend.organizationId,
      rainApiBaseUrl: backend.rainApiBaseUrl,
      authTokenProvider: config.authTokenProvider,
      passkeyDomain: config.passkeyDomain,
      sponsorGas: config.sponsorGas,
      sessionPolicy: config.sessionPolicy,
      onSessionExpired: config.onSessionExpired,
    });
    this.capabilities = this.#backing.capabilities;
  }

  create(context: ProviderContext): Promise<WalletProvider> {
    return this.#backing.create(context);
  }

  /** Auth over time, in every tab. Delivers the current state on subscribe. */
  get authState(): Subscribable<RainWalletAuthState> {
    return this.#backing.authState;
  }

  /** The auth state right now; `unauthenticated` after {@link close}. */
  currentAuthState(): RainWalletAuthState {
    return this.#open ? this.#backing.currentAuthState() : "unauthenticated";
  }

  /** Waits for the stored session to be read. Call it early: passkey calls are faster afterwards. */
  awaitSessionRestore(options: { timeoutMs?: number } = {}): Promise<void> {
    return this.#backing.awaitSessionRestore(options);
  }

  /** True when a session with more than 30 seconds left is loaded, so login can be skipped. */
  hasActiveSession(): boolean {
    return this.#open && this.#backing.hasActiveSession();
  }

  /** Sends a one-time login code by email, or by SMS to a phone number. */
  sendLoginCode(contact: RainWalletContact): Promise<void> {
    return this.#run(() => this.#backing.sendLoginCode(contact));
  }

  /**
   * Confirms the code, signing the user up on first login, and provisions the EVM and Solana
   * accounts. A wrong code throws `InvalidLoginCode` (RAIN_203) and keeps the challenge, so the user
   * can retype it. Resolves `secondCodeRequired` instead of signing in when the account also needs a
   * code from its other contact.
   */
  confirmLoginCode(code: string): Promise<RainWalletLoginOutcome> {
    return this.#run(() => this.#backing.confirmLoginCode(code));
  }

  /**
   * Sends the second code of a two-code login to the contact {@link confirmLoginCode} reported; Rain
   * picks the destination. Call it again to resend: each send restarts the 5-minute window.
   */
  sendSecondLoginCode(): Promise<void> {
    return this.#run(() => this.#backing.sendSecondLoginCode());
  }

  /**
   * Confirms the second code and signs in. A wrong code throws `InvalidLoginCode` (RAIN_203) and keeps
   * the attempt. Too many wrong codes, an expired attempt or a rejected wallet auth token end it (the
   * token is not renewed mid-attempt): start again with {@link sendLoginCode}.
   */
  confirmSecondLoginCode(code: string): Promise<void> {
    return this.#run(() => this.#backing.confirmSecondLoginCode(code));
  }

  /** Signs an existing user in with a passkey. Call directly from a click handler (Safari requires it). */
  loginWithPasskey(): Promise<void> {
    return this.#run(() => this.#backing.loginWithPasskey());
  }

  /**
   * Creates a NEW account with a passkey. Every call mints a fresh account, so returning users must
   * use {@link loginWithPasskey} or a login code. The browser prompts once, to create the passkey,
   * or twice when the first login falls back to it. Call directly from a click handler.
   */
  signUpWithPasskey(): Promise<void> {
    return this.#run(() => this.#backing.signUpWithPasskey());
  }

  /** Registers a passkey on the current account (live session required). Call from a click handler. */
  addPasskey(): Promise<void> {
    return this.#run(() => this.#backing.addPasskey());
  }

  /** Sends a code to a contact to attach to the current account (live session required). */
  sendContactVerificationCode(contact: RainWalletContact): Promise<void> {
    return this.#run(() => this.#backing.sendContactVerificationCode(contact));
  }

  /**
   * Confirms the code and attaches the contact, verified, as a login method for this account.
   * Accounts never merge. A wrong code throws `InvalidLoginCode` (RAIN_203).
   */
  confirmContactVerification(code: string): Promise<void> {
    return this.#run(() => this.#backing.confirmContactVerification(code));
  }

  /** Logs out in every tab. A no-op without a session; never fires `onSessionExpired`. */
  logout(): Promise<void> {
    return this.#run(() => this.#backing.logout());
  }

  /** The session over time; the first subscriber starts the session monitor. */
  get sessionState(): Subscribable<RainWalletSessionState> {
    return this.#backing.sessionState;
  }

  /** The last session state seen; `loading` until the session has been read once. */
  currentSessionState(): RainWalletSessionState {
    return this.#backing.currentSessionState();
  }

  /** Refreshes the session regardless of remaining lifetime; `TokenExpired` when it cannot be. */
  refreshSession(): Promise<void> {
    return this.#backing.refreshSession();
  }

  /**
   * Mounts an isolated frame showing the 12-word recovery phrase. The phrase restores both the EVM
   * and the Solana account, and the host page never sees it. Gate the call (for example behind a
   * re-authentication) before showing it.
   */
  exportRecoveryPhrase(options: RainWalletExportFrameOptions): Promise<RainWalletExportFrame> {
    return this.#run(() => this.#backing.exportRecoveryPhrase(options));
  }

  /** Mounts an isolated frame showing one account's private key. */
  exportPrivateKey(
    account: RainWalletKeyAccount,
    options: RainWalletExportFrameOptions,
  ): Promise<RainWalletExportFrame> {
    return this.#run(() => this.#backing.exportPrivateKey(account, options));
  }

  /**
   * The recovery phrase as a string. Unsafe on the web: any script on the page can read it. Prefer
   * {@link exportRecoveryPhrase}. Never logged, cached or persisted by the SDK.
   */
  exportRecoveryPhraseValue(): Promise<string> {
    return this.#run(() => this.#backing.exportRecoveryPhraseValue());
  }

  /**
   * One account's private key as a string: Ethereum as `0x` + 64 lowercase hex, Solana as plain
   * Base58 of the 64-byte keypair (what Solana wallets import). Unsafe on the web; prefer
   * {@link exportPrivateKey}.
   */
  exportPrivateKeyValue(account: RainWalletKeyAccount): Promise<string> {
    return this.#run(() => this.#backing.exportPrivateKeyValue(account));
  }

  /**
   * Terminal: stops the session monitor and makes this provider inert. Auth and export calls throw
   * `InvalidConfig` (RAIN_102) afterwards, `currentAuthState()` is `unauthenticated` and
   * `hasActiveSession()` is false. Idempotent.
   */
  close(): void {
    this.#open = false;
    this.#backing.close();
  }

  async #run<T>(task: () => Promise<T>): Promise<T> {
    if (!this.#open) throw new RainError.InvalidConfig("This RainProvider was closed; build a new one");
    return task();
  }
}
