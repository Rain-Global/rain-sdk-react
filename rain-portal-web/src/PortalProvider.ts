import {
  type Capability,
  type ProviderContext,
  type ProviderDescriptor,
  ProviderId,
  RainError,
  SessionPolicy,
  type SessionPolicyOptions,
  type Subscribable,
  type WalletProvider,
} from "@rainxyz/core";
import { createPortalClient, type PortalClient, type PortalClientOptions } from "./PortalClient";
import { registerPortalErrorMapping } from "./PortalErrorMapping";
import { PortalSessionCoordinator, type PortalSessionState } from "./PortalSessionCoordinator";
import { PortalWalletProviderAdapter, portalCapabilities } from "./PortalWalletProviderAdapter";

/** Refresh and retry behavior for the Portal session. Out-of-range values throw `InvalidConfig`. */
export type PortalSessionPolicy = Pick<
  SessionPolicyOptions,
  "autoRefresh" | "maxTransientRetries" | "initialRetryDelayMs" | "maxRetryDelayMs"
>;

export interface PortalConfig {
  /** The Client Session Token your backend minted for this user. */
  sessionToken: string;
  /** Portal's default EIP-155 chain. */
  chainId?: number | undefined;
  /** Sign without Portal's approval prompt. Default true: Rain flows are approved in the host UI. */
  autoApprove?: boolean | undefined;
  /** Portal API host override. */
  host?: string | undefined;
  sessionPolicy?: PortalSessionPolicy | undefined;
  /**
   * Re-mints a Client Session Token after Portal rejects the current one; return `null` to decline.
   * Without it, a rejected token ends the session.
   */
  onSessionTokenNeeded?: (() => Promise<string | null | undefined>) | undefined;
  /** Fires once per dead token. Re-authenticate here. */
  onSessionExpired?: (() => void) | undefined;
}

export interface PortalProviderOptions {
  /** Called with every `Portal` built, including rebuilds after a token change. */
  onPortalCreated?: ((portal: PortalClient) => void) | undefined;
  /** @internal Test seam. */
  createClient?: ((options: PortalClientOptions) => Promise<PortalClient>) | undefined;
  /** @internal Test seam. */
  sleep?: ((ms: number) => Promise<void>) | undefined;
}

/**
 * The Portal MPC wallet provider, EVM only. Bring-your-own: your backend creates the Portal client
 * and mints its Client Session Token.
 *
 * ```ts
 * import { PortalProvider as RainPortal } from "@rainxyz/portal";
 * const rain = await RainSdk.builder().rpcEndpoints({ 8453: url }).register(new RainPortal({ sessionToken })).build();
 * ```
 */
export class PortalProvider implements ProviderDescriptor {
  readonly id = ProviderId.portal;
  readonly capabilities: ReadonlySet<Capability> = portalCapabilities;

  readonly #config: PortalConfig;
  readonly #options: PortalProviderOptions;
  readonly #sessions: PortalSessionCoordinator;
  #portal: PortalClient | undefined;
  #clientOptions: PortalClientOptions | undefined;

  constructor(config: PortalConfig, options: PortalProviderOptions = {}) {
    registerPortalErrorMapping();
    if (typeof config?.sessionToken !== "string") {
      throw new RainError.InvalidConfig("PortalConfig.sessionToken is required");
    }
    this.#config = config;
    this.#options = options;
    this.#sessions = new PortalSessionCoordinator(SessionPolicy.create(config.sessionPolicy), {
      onSessionTokenNeeded: config.onSessionTokenNeeded,
      onSessionExpired: config.onSessionExpired,
      installToken: (token) => this.#install(token),
      sleep: options.sleep,
    });
  }

  /** The session over time, driven by call outcomes and refreshes. */
  get sessionState(): Subscribable<PortalSessionState> {
    return this.#sessions.sessionState;
  }

  currentSessionState(): PortalSessionState {
    return this.#sessions.currentState();
  }

  /** Re-mints through `onSessionTokenNeeded` and rebuilds the client; `TokenExpired` on failure. */
  async refreshSession(): Promise<void> {
    this.#requireCreated();
    try {
      await this.#sessions.refreshNow();
    } catch (error) {
      throw RainError.from(error);
    }
  }

  /**
   * Installs a token your app minted and rebuilds the client around it. Throws `InvalidConfig` when
   * it cannot be installed; the current client stays live.
   */
  async updateSessionToken(sessionToken: string): Promise<void> {
    this.#requireCreated();
    await this.#sessions.installNow(sessionToken);
  }

  /** Silences the session hooks; call when discarding this provider. */
  close(): void {
    this.#sessions.stop();
  }

  async create(context: ProviderContext): Promise<WalletProvider> {
    if (!this.#config.sessionToken.trim()) {
      throw new RainError.Unauthorized("Portal session token must not be empty");
    }
    const rpcConfig: Record<string, string> = {};
    for (const [chainId, url] of Object.entries(context.rpcEndpoints)) rpcConfig[`eip155:${chainId}`] = url;
    this.#clientOptions = {
      rpcConfig,
      authToken: this.#config.sessionToken,
      autoApprove: this.#config.autoApprove ?? true,
      chainId: this.#config.chainId,
      host: this.#config.host,
    };
    try {
      this.#portal = await this.#build(this.#clientOptions);
    } catch (error) {
      throw RainError.from(error);
    }
    return new PortalWalletProviderAdapter({
      portal: () => this.#current(),
      sessions: this.#sessions,
      tokenStore: context.tokenStore,
      sleep: this.#options.sleep,
    });
  }

  async #install(token: string): Promise<void> {
    if (!this.#clientOptions) throw new RainError.SdkNotInitialized();
    const options = { ...this.#clientOptions, authToken: token };
    this.#portal = await this.#build(options);
    this.#clientOptions = options;
  }

  async #build(options: PortalClientOptions): Promise<PortalClient> {
    const portal = await (this.#options.createClient ?? createPortalClient)(options);
    this.#options.onPortalCreated?.(portal);
    return portal;
  }

  #current(): PortalClient {
    if (!this.#portal) throw new RainError.SdkNotInitialized();
    return this.#portal;
  }

  #requireCreated(): void {
    if (!this.#portal) throw new RainError.SdkNotInitialized();
  }
}
