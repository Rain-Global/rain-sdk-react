import { RainError, SessionPolicy, type Subscribable } from "@rainxyz/core";
import { isSecureUrl, SessionCoordinator } from "@rainxyz/core/adapter";
import type { TurnkeySDKClientConfig } from "@turnkey/core";
import { type TurnkeyClientLike, type TurnkeySessionInfo, turnkeySessionBackend } from "../TurnkeyClientLike";
import { TurnkeyExporter, type TurnkeyExportLoaders } from "../TurnkeyExport";
import {
  PARTS,
  TurnkeyProvider,
  type TurnkeyProviderParts,
  type TurnkeySessionPolicy,
} from "../TurnkeyProvider";
import {
  ManagedTurnkeyAuth,
  type ManagedTurnkeyClient,
  type TurnkeyAuthState,
  type TurnkeyLoginOutcome,
} from "./ManagedTurnkeyAuth";
import { RainApiAuthBackend } from "./RainApiAuthBackend";
import { browserSessionSync, type SessionSync } from "./SessionSync";
import type { CanonicalContact, TurnkeyLoginContact } from "./TurnkeyLoginContact";

/** Managed mode: the SDK owns the `TurnkeyClient` and authentication. */
export interface ManagedTurnkeyConfig {
  /** The Turnkey parent organization the rain-api at `rainApiBaseUrl` creates accounts under. */
  organizationId: string;
  /** The rain-api origin, such as `https://api-dev.rain.xyz`. */
  rainApiBaseUrl: string;
  /**
   * Mints a wallet auth token on the host's backend, bound to `contact` (canonical form), or
   * contact-less when `contact` is `null` (passkey signup only).
   */
  authTokenProvider: (contact: TurnkeyLoginContact | null) => Promise<string>;
  /** Passkey relying-party id: this page's host or a parent domain of it. Unset turns passkeys off. */
  passkeyDomain?: string | null | undefined;
  sponsorGas?: boolean | undefined;
  sessionPolicy?: TurnkeySessionPolicy | undefined;
  onSessionExpired?: (() => void) | undefined;
  exportFrameUrl?: string | undefined;
}

/** Replacements for the browser and vendor pieces, for tests. */
export interface ManagedTurnkeySeams {
  createClient?: (config: TurnkeySDKClientConfig) => Promise<ManagedTurnkeyClient>;
  fetchFn?: typeof fetch;
  encryptOtpCode?: (code: string, targetBundle: string, publicKey: string) => Promise<string>;
  sync?: SessionSync;
  hostname?: () => string | undefined;
  nowSeconds?: () => number;
  sleep?: (ms: number) => Promise<void>;
  exportLoaders?: TurnkeyExportLoaders;
}

const SYNC_CHANNEL = "rain-turnkey-session";

let configured: { key: string; load: () => Promise<ManagedTurnkeyClient> } | undefined;

async function createVendorClient(config: TurnkeySDKClientConfig): Promise<ManagedTurnkeyClient> {
  const { TurnkeyClient } = await import("@turnkey/core");
  const client = new TurnkeyClient(config);
  await client.init();
  return client;
}

function memoize<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => {
    pending ??= load().catch((error: unknown) => {
      pending = undefined;
      throw error;
    });
    return pending;
  };
}

/** One vendor client per page: its session storage is shared by every client on the origin. */
function pageClient(config: TurnkeySDKClientConfig): () => Promise<ManagedTurnkeyClient> {
  const key = JSON.stringify([config.organizationId, config.passkeyConfig?.rpId ?? null]);
  if (!configured) configured = { key, load: memoize(() => createVendorClient(config)) };
  if (configured.key === key) return configured.load;
  const error = new RainError.InvalidConfig(
    "The wallet backend is already configured with different settings on this page; reload to change them",
  );
  return () => Promise.reject(error);
}

const CLIENT_METHODS = [
  "getSession",
  "refreshSession",
  "fetchWallets",
  "ethSendTransaction",
  "solSendTransaction",
  "exportWallet",
  "exportWalletAccount",
] as const;
const HTTP_METHODS = [
  "getNonces",
  "getSendTransactionStatus",
  "getWalletAddressBalances",
  "getActivities",
  "listEthTransactionHistory",
  "listSolTransactionHistory",
  "signRawPayload",
] as const;

type AnyMethod = (...args: unknown[]) => Promise<unknown>;

/** A client whose every call waits for the vendor client to initialize, so nothing runs at construction. */
function deferredClient(load: () => Promise<ManagedTurnkeyClient>): TurnkeyClientLike {
  const forward = (pick: (client: ManagedTurnkeyClient) => object, name: string): AnyMethod => {
    return async (...args) => {
      const target = pick(await load()) as Record<string, AnyMethod>;
      return target[name]!(...args);
    };
  };
  const httpClient = Object.fromEntries(
    HTTP_METHODS.map((name) => [name, forward((c) => c.httpClient, name)]),
  );
  const client = Object.fromEntries(CLIENT_METHODS.map((name) => [name, forward((c) => c, name)]));
  return { ...client, httpClient } as unknown as TurnkeyClientLike;
}

interface ManagedParts {
  parts: TurnkeyProviderParts;
  auth: ManagedTurnkeyAuth;
  sync: SessionSync;
}

function rainApiOrigin(baseUrl: unknown): string {
  if (typeof baseUrl !== "string" || !isSecureUrl(baseUrl)) {
    throw new RainError.InvalidConfig("The Rain API base URL must be an https URL");
  }
  const url = new URL(baseUrl);
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

function contactForHost(contact: CanonicalContact | null): TurnkeyLoginContact | null {
  if (!contact) return null;
  return contact.kind === "email" ? { email: contact.value } : { phone: contact.value };
}

async function encryptOtpCodeToBundle(
  code: string,
  targetBundle: string,
  publicKey: string,
): Promise<string> {
  const { encryptOtpCodeToBundle } = await import("@turnkey/crypto");
  return encryptOtpCodeToBundle(code, targetBundle, publicKey);
}

function managedParts(config: ManagedTurnkeyConfig, seams: ManagedTurnkeySeams): ManagedParts {
  if (!config?.organizationId) throw new RainError.InvalidConfig("Managed Turnkey needs an organizationId");
  const rainApiBaseUrl = rainApiOrigin(config.rainApiBaseUrl);
  const authTokenProvider = config.authTokenProvider;
  if (typeof authTokenProvider !== "function") {
    throw new RainError.InvalidConfig(
      "authTokenProvider must be a function that returns a wallet auth token",
    );
  }
  const passkeyDomain = config.passkeyDomain?.trim() || undefined;
  const vendorConfig: TurnkeySDKClientConfig = {
    organizationId: config.organizationId,
    ...(passkeyDomain ? { passkeyConfig: { rpId: passkeyDomain } } : {}),
  };
  const load = seams.createClient
    ? memoize(() => seams.createClient!(vendorConfig))
    : pageClient(vendorConfig);
  const sync = seams.sync ?? browserSessionSync(SYNC_CHANNEL);
  const client = deferredClient(load);
  const base = turnkeySessionBackend(client, (task) => sync.exclusive(task));
  const sessions = new SessionCoordinator<TurnkeySessionInfo>(
    {
      ...base,
      async refresh(expirationSeconds) {
        await base.refresh(expirationSeconds);
        sync.post("refreshed");
      },
    },
    SessionPolicy.create(config.sessionPolicy),
    {
      onSessionExpired: config.onSessionExpired,
      ...(seams.nowSeconds ? { nowSeconds: seams.nowSeconds } : {}),
      ...(seams.sleep ? { sleep: seams.sleep } : {}),
    },
  );
  const auth = new ManagedTurnkeyAuth({
    client: load,
    backend: new RainApiAuthBackend({ baseUrl: rainApiBaseUrl, fetchFn: seams.fetchFn }),
    authToken: (contact) => authTokenProvider(contactForHost(contact)),
    encryptOtpCode: seams.encryptOtpCode ?? encryptOtpCodeToBundle,
    sessions,
    sync,
    passkeyDomain,
    hostname: seams.hostname ?? (() => (typeof location === "undefined" ? undefined : location.hostname)),
    ...(seams.nowSeconds ? { nowSeconds: seams.nowSeconds } : {}),
  });
  return {
    parts: {
      client,
      sessions,
      exporter: new TurnkeyExporter(client, sessions, config.exportFrameUrl, seams.exportLoaders),
      sponsorGas: config.sponsorGas ?? true,
      monitorSessions: config.onSessionExpired !== undefined,
    },
    auth,
    sync,
  };
}

/**
 * A `TurnkeyProvider` whose client and authentication the SDK owns: login codes by email or SMS,
 * passkeys, contact attach and logout, with the session shared by every tab of the origin.
 * Not public API; the Rain wallet is its only consumer.
 */
export class ManagedTurnkeyProvider extends TurnkeyProvider {
  readonly #auth: ManagedTurnkeyAuth;
  readonly #sync: SessionSync;
  readonly #unsubscribe: () => void;
  #open = true;

  constructor(config: ManagedTurnkeyConfig, seams: ManagedTurnkeySeams = {}) {
    const built = managedParts(config, seams);
    super(built.parts, PARTS);
    this.#auth = built.auth;
    this.#sync = built.sync;
    this.#unsubscribe = built.sync.subscribe((event) => this.#auth.onSyncEvent(event));
  }

  get authState(): Subscribable<TurnkeyAuthState> {
    return this.#auth.authState;
  }

  currentAuthState(): TurnkeyAuthState {
    return this.#open ? this.#auth.currentAuthState() : "unauthenticated";
  }

  hasActiveSession(): boolean {
    return this.#open && this.#auth.hasActiveSession();
  }

  awaitSessionRestore(options: { timeoutMs?: number } = {}): Promise<void> {
    return this.#auth.awaitSessionRestore(options.timeoutMs ?? 5000);
  }

  sendLoginCode(contact: TurnkeyLoginContact): Promise<void> {
    return this.#run(() => this.#auth.sendLoginCode(contact));
  }

  confirmLoginCode(code: string): Promise<TurnkeyLoginOutcome> {
    return this.#run(() => this.#auth.confirmLoginCode(code));
  }

  sendSecondLoginCode(): Promise<void> {
    return this.#run(() => this.#auth.sendSecondLoginCode());
  }

  confirmSecondLoginCode(code: string): Promise<void> {
    return this.#run(() => this.#auth.confirmSecondLoginCode(code));
  }

  loginWithPasskey(): Promise<void> {
    return this.#run(() => this.#auth.loginWithPasskey());
  }

  signUpWithPasskey(): Promise<void> {
    return this.#run(() => this.#auth.signUpWithPasskey());
  }

  addPasskey(): Promise<void> {
    return this.#run(() => this.#auth.addPasskey());
  }

  sendContactVerificationCode(contact: TurnkeyLoginContact): Promise<void> {
    return this.#run(() => this.#auth.sendContactVerificationCode(contact));
  }

  confirmContactVerification(code: string): Promise<void> {
    return this.#run(() => this.#auth.confirmContactVerification(code));
  }

  logout(): Promise<void> {
    return this.#run(() => this.#auth.logout());
  }

  override close(): void {
    if (this.#open) {
      this.#open = false;
      this.#auth.reset();
      this.#unsubscribe();
      this.#sync.close();
    }
    super.close();
  }

  async #run<T>(task: () => Promise<T>): Promise<T> {
    if (!this.#open) throw new RainError.InvalidConfig("This provider is closed");
    return task();
  }
}

/** Forgets the page's configured backend. For tests only. */
export function resetManagedTurnkeyForTests(): void {
  configured = undefined;
}
