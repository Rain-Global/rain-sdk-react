import {
  type Capability,
  type ProviderContext,
  type ProviderDescriptor,
  ProviderId,
  type ProviderSessionState,
  RainError,
  SessionPolicy,
  type SessionPolicyOptions,
  type Subscribable,
  type WalletProvider,
} from "@rainxyz/core";
import { SessionCoordinator } from "@rainxyz/core/adapter";
import type { TurnkeyClient } from "@turnkey/core";
import { type TurnkeyClientLike, type TurnkeySessionInfo, turnkeySessionBackend } from "./TurnkeyClientLike";
import { registerTurnkeyErrorMapping } from "./TurnkeyErrorMapping";
import {
  type ExportFrame,
  type ExportFrameOptions,
  TurnkeyExporter,
  type TurnkeyKeyAccount,
} from "./TurnkeyExport";
import { TurnkeyWalletProviderAdapter, turnkeyCapabilities } from "./TurnkeyWalletProviderAdapter";

/** Expiry, refresh and retry behavior for the Turnkey session. */
export type TurnkeySessionPolicy = SessionPolicyOptions;

/** The Turnkey session at the Rain boundary. */
export type TurnkeySessionState = ProviderSessionState;

/** Bring-your-own configuration: the host authenticates with `@turnkey/core` and hands Rain the client. */
export interface TurnkeyConfig {
  /** An initialized `TurnkeyClient` holding the user's session. */
  client: TurnkeyClient;
  /** Overrides the EVM address; defaults to the session's first Ethereum account. */
  walletAddress?: string | undefined;
  /**
   * Sponsor every send on a Turnkey broadcast chain through Turnkey's Gas Station. Default true; pass
   * false on an organization without Gas Sponsorship, where Turnkey rejects sponsored sends. Fee
   * estimates still quote the on-chain cost.
   */
  sponsorGas?: boolean | undefined;
  /** Out-of-range values throw `InvalidConfig` (RAIN_102) from the constructor. */
  sessionPolicy?: TurnkeySessionPolicy | undefined;
  /** Fires once per session death, from a wallet call or the session monitor. Re-authenticate here. */
  onSessionExpired?: (() => void) | undefined;
  /** The export frame's origin. Defaults to Turnkey's hosted frame. */
  exportFrameUrl?: string | undefined;
}

/** @internal What a Turnkey provider is built from, in either mode. */
export interface TurnkeyProviderParts {
  client: TurnkeyClientLike;
  sessions: SessionCoordinator<TurnkeySessionInfo>;
  exporter: TurnkeyExporter;
  sponsorGas: boolean;
  walletAddress?: string | undefined;
  monitorSessions: boolean;
}

/**
 * The Turnkey wallet provider. Publicly bring-your-own: the host owns authentication and passes an
 * authenticated `TurnkeyClient`.
 *
 * ```ts
 * import { TurnkeyProvider as RainTurnkey } from "@rainxyz/turnkey";
 * const rain = await RainSdk.builder().rpcEndpoints({ 8453: url }).register(new RainTurnkey({ client })).build();
 * ```
 */
export class TurnkeyProvider implements ProviderDescriptor {
  readonly id = ProviderId.turnkey;
  readonly capabilities: ReadonlySet<Capability>;

  readonly #parts: TurnkeyProviderParts;
  #closed = false;

  constructor(config: TurnkeyConfig);
  /** @internal */
  constructor(config: TurnkeyConfig | TurnkeyProviderParts, internal: typeof PARTS);
  constructor(config: TurnkeyConfig | TurnkeyProviderParts, internal?: typeof PARTS) {
    registerTurnkeyErrorMapping();
    this.#parts = internal === PARTS ? (config as TurnkeyProviderParts) : byoParts(config as TurnkeyConfig);
    this.capabilities = turnkeyCapabilities(this.#parts.sponsorGas);
  }

  /** The session over time; the first subscriber starts the session monitor. */
  get sessionState(): Subscribable<TurnkeySessionState> {
    return this.#parts.sessions.sessionState;
  }

  /** The last session state seen; `loading` until the session has been read once. */
  currentSessionState(): TurnkeySessionState {
    return this.#parts.sessions.currentState();
  }

  /** Refreshes the session regardless of remaining lifetime; `TokenExpired` when it cannot be. */
  async refreshSession(): Promise<void> {
    try {
      await this.#parts.sessions.refreshNow();
    } catch (error) {
      throw RainError.from(error);
    }
  }

  /** Terminal: stops the session monitor; export throws `InvalidConfig` afterwards. */
  close(): void {
    this.#closed = true;
    this.#parts.sessions.stopMonitoring();
  }

  async create(context: ProviderContext): Promise<WalletProvider> {
    const { client, sessions, sponsorGas, walletAddress, monitorSessions } = this.#parts;
    if (monitorSessions) sessions.startMonitoring();
    const adapter = new TurnkeyWalletProviderAdapter({
      client,
      sessions,
      rpcEndpoints: context.rpcEndpoints,
      jsonRpc: context.jsonRpcClient,
      chainReader: context.evmChainReader,
      solana: context.solanaSupport,
      tokenStore: context.tokenStore,
      sponsorGas,
      walletAddress,
    });
    await adapter.getWalletAddress();
    return adapter;
  }

  /** Mounts Turnkey's export frame showing the 12-word recovery phrase. The host never sees it. */
  exportRecoveryPhrase(options: ExportFrameOptions): Promise<ExportFrame> {
    return this.#exporter().then((exporter) => exporter.recoveryPhraseFrame(options));
  }

  /** Mounts the export frame showing one account's private key. */
  exportPrivateKey(account: TurnkeyKeyAccount, options: ExportFrameOptions): Promise<ExportFrame> {
    return this.#exporter().then((exporter) => exporter.privateKeyFrame(account, options));
  }

  /**
   * The recovery phrase as a string. Unsafe on the web: any script on the page can read it. Prefer
   * {@link exportRecoveryPhrase}.
   */
  exportRecoveryPhraseValue(): Promise<string> {
    return this.#exporter().then((exporter) => exporter.recoveryPhraseValue());
  }

  /**
   * One account's private key as a string: Ethereum as `0x` + 64 hex, Solana as plain Base58 of the
   * 64-byte keypair. Unsafe on the web; prefer {@link exportPrivateKey}.
   */
  exportPrivateKeyValue(account: TurnkeyKeyAccount): Promise<string> {
    return this.#exporter().then((exporter) => exporter.privateKeyValue(account));
  }

  async #exporter(): Promise<TurnkeyExporter> {
    if (this.#closed) throw new RainError.InvalidConfig("This provider is closed");
    return this.#parts.exporter;
  }
}

/** @internal Construction token for {@link TurnkeyProvider} from prebuilt parts. */
export const PARTS: unique symbol = Symbol("TurnkeyProviderParts");

function byoParts(config: TurnkeyConfig): TurnkeyProviderParts {
  if (!config?.client) throw new RainError.InvalidConfig("TurnkeyConfig.client is required");
  const sessions = new SessionCoordinator(
    turnkeySessionBackend(config.client),
    SessionPolicy.create(config.sessionPolicy),
    { onSessionExpired: config.onSessionExpired },
  );
  return {
    client: config.client,
    sessions,
    exporter: new TurnkeyExporter(config.client, sessions, config.exportFrameUrl),
    sponsorGas: config.sponsorGas ?? true,
    walletAddress: config.walletAddress,
    monitorSessions: config.onSessionExpired !== undefined,
  };
}
