import { RainError } from "@rainxyz/core";
import { decodeBase58, isSecureUrl, type SessionCoordinator } from "@rainxyz/core/adapter";
import type { Wallet } from "@turnkey/core";
import type { TurnkeyClientLike, TurnkeySessionInfo } from "./TurnkeyClientLike";

/** The account a private-key export targets. */
export type TurnkeyKeyAccount = "ethereum" | "solana";

export interface ExportFrameOptions {
  /** The element the export frame mounts in. The frame decrypts and shows the value in its own origin. */
  readonly container: HTMLElement;
}

/** A mounted export frame. `close()` removes it and drops its key. */
export interface ExportFrame {
  close(): void;
}

/** Turnkey's hosted export frame. */
export const DEFAULT_EXPORT_FRAME_URL = "https://export.turnkey.com";

interface CryptoModule {
  generateP256KeyPair(): { privateKey: string; publicKeyUncompressed: string };
  decryptExportBundle(params: {
    exportBundle: string;
    embeddedKey: string;
    organizationId: string;
    keyFormat?: "SOLANA" | "HEXADECIMAL";
    returnMnemonic: boolean;
  }): Promise<string>;
}

interface FrameStamper {
  init(): Promise<string>;
  injectWalletExportBundle(bundle: string, organizationId: string): Promise<boolean>;
  injectKeyExportBundle(
    bundle: string,
    organizationId: string,
    keyFormat?: never,
    address?: string,
  ): Promise<boolean>;
  clear(): void;
}

interface IframeModule {
  IframeStamper: new (config: {
    iframeUrl: string;
    iframeElementId: string;
    iframeContainer: HTMLElement;
  }) => FrameStamper;
  KeyFormat: { Hexadecimal: string; Solana: string };
}

/** @internal Test seams for the lazily loaded vendor modules. */
export interface TurnkeyExportLoaders {
  loadCrypto?: () => Promise<CryptoModule>;
  loadIframe?: () => Promise<IframeModule>;
}

const ADDRESS_FORMAT: Record<TurnkeyKeyAccount, string> = {
  ethereum: "ADDRESS_FORMAT_ETHEREUM",
  solana: "ADDRESS_FORMAT_SOLANA",
};

/**
 * Key export: the one seed as a 12-word phrase, Ethereum keys as `0x` + 64 lowercase hex, Solana
 * keys as plain Base58 of the 64-byte priv‖pub keypair. Values are never logged, cached or persisted.
 */
export class TurnkeyExporter {
  readonly #client: TurnkeyClientLike;
  readonly #sessions: SessionCoordinator<TurnkeySessionInfo>;
  readonly #frameUrl: string;
  readonly #loadCrypto: () => Promise<CryptoModule>;
  readonly #loadIframe: () => Promise<IframeModule>;

  constructor(
    client: TurnkeyClientLike,
    sessions: SessionCoordinator<TurnkeySessionInfo>,
    frameUrl: string = DEFAULT_EXPORT_FRAME_URL,
    loaders: TurnkeyExportLoaders = {},
  ) {
    if (!isSecureUrl(frameUrl))
      throw new RainError.InvalidConfig("The export frame URL must be an https URL");
    this.#client = client;
    this.#sessions = sessions;
    this.#frameUrl = frameUrl;
    this.#loadCrypto = loaders.loadCrypto ?? (() => import("@turnkey/crypto") as Promise<CryptoModule>);
    this.#loadIframe =
      loaders.loadIframe ?? (() => import("@turnkey/iframe-stamper") as unknown as Promise<IframeModule>);
  }

  recoveryPhraseValue(): Promise<string> {
    return mapped(async () => {
      const crypto = await this.#loadCrypto();
      const keyPair = crypto.generateP256KeyPair();
      const { bundle, organizationId } = await this.#exportWallet(keyPair.publicKeyUncompressed);
      const phrase = await crypto.decryptExportBundle({
        exportBundle: bundle,
        embeddedKey: keyPair.privateKey,
        organizationId,
        returnMnemonic: true,
      });
      return phrase.trim();
    });
  }

  privateKeyValue(account: TurnkeyKeyAccount): Promise<string> {
    return mapped(async () => {
      const crypto = await this.#loadCrypto();
      const keyPair = crypto.generateP256KeyPair();
      const { bundle, organizationId } = await this.#exportAccount(account, keyPair.publicKeyUncompressed);
      const value = await crypto.decryptExportBundle({
        exportBundle: bundle,
        embeddedKey: keyPair.privateKey,
        organizationId,
        keyFormat: account === "solana" ? "SOLANA" : "HEXADECIMAL",
        returnMnemonic: false,
      });
      return account === "solana" ? requireSolanaKeypair(value) : requireEthereumKey(value);
    });
  }

  recoveryPhraseFrame(options: ExportFrameOptions): Promise<ExportFrame> {
    return this.#mountFrame(options, async (stamper, targetPublicKey) => {
      const { bundle, organizationId } = await this.#exportWallet(targetPublicKey);
      await stamper.injectWalletExportBundle(bundle, organizationId);
    });
  }

  privateKeyFrame(account: TurnkeyKeyAccount, options: ExportFrameOptions): Promise<ExportFrame> {
    return this.#mountFrame(options, async (stamper, targetPublicKey, iframe) => {
      const { bundle, organizationId, address } = await this.#exportAccount(account, targetPublicKey);
      const keyFormat = account === "solana" ? iframe.KeyFormat.Solana : iframe.KeyFormat.Hexadecimal;
      await stamper.injectKeyExportBundle(bundle, organizationId, keyFormat as never, address);
    });
  }

  #mountFrame(
    options: ExportFrameOptions,
    inject: (stamper: FrameStamper, targetPublicKey: string, iframe: IframeModule) => Promise<void>,
  ): Promise<ExportFrame> {
    return mapped(async () => {
      if (!options?.container)
        throw new RainError.InvalidConfig("Export needs a container element to mount in");
      const iframe = await this.#loadIframe();
      const stamper = new iframe.IframeStamper({
        iframeUrl: this.#frameUrl,
        iframeElementId: `rain-export-${globalThis.crypto.randomUUID()}`,
        iframeContainer: options.container,
      });
      try {
        await inject(stamper, await stamper.init(), iframe);
      } catch (error) {
        stamper.clear();
        throw error;
      }
      let closed = false;
      return {
        close() {
          if (closed) return;
          closed = true;
          stamper.clear();
        },
      };
    });
  }

  /** The wallet carrying the Ethereum account, so the phrase and the exported key always agree. */
  async #exportWallet(targetPublicKey: string): Promise<{ bundle: string; organizationId: string }> {
    return this.#sessions.executeWrite(async (session) => {
      const wallets = await this.#client.fetchWallets({ organizationId: session.organizationId });
      const wallet = findWallet(wallets, "ethereum");
      if (!wallet) throw new RainError.WalletUnavailable("Turnkey session has no wallet to export");
      const bundle = await this.#client.exportWallet({
        walletId: wallet.walletId,
        targetPublicKey,
        organizationId: session.organizationId,
      });
      return { bundle, organizationId: session.organizationId };
    });
  }

  async #exportAccount(
    account: TurnkeyKeyAccount,
    targetPublicKey: string,
  ): Promise<{ bundle: string; organizationId: string; address: string }> {
    return this.#sessions.executeWrite(async (session) => {
      const wallets = await this.#client.fetchWallets({ organizationId: session.organizationId });
      const address = findWallet(wallets, account)?.accounts.find(
        (a) => a.addressFormat === ADDRESS_FORMAT[account],
      )?.address;
      if (!address)
        throw new RainError.WalletUnavailable(`Turnkey session has no ${account} account to export`);
      const bundle = await this.#client.exportWalletAccount({
        address,
        targetPublicKey,
        organizationId: session.organizationId,
      });
      return { bundle, organizationId: session.organizationId, address };
    });
  }
}

function findWallet(wallets: readonly Wallet[], account: TurnkeyKeyAccount): Wallet | undefined {
  return wallets.find(
    (wallet) =>
      (wallet as { source?: string }).source !== "connected" &&
      wallet.accounts.some((a) => a.addressFormat === ADDRESS_FORMAT[account]),
  );
}

function requireEthereumKey(hex: string): string {
  const clean = hex.trim().toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{1,64}$/.test(clean))
    throw new RainError.InternalError("Turnkey returned a malformed Ethereum key");
  return `0x${clean.padStart(64, "0")}`;
}

function requireSolanaKeypair(base58: string): string {
  const value = base58.trim();
  let length = 0;
  try {
    length = decodeBase58(value).length;
  } catch {
    length = 0;
  }
  if (length !== 64) throw new RainError.InternalError("Turnkey returned a malformed Solana keypair");
  return value;
}

async function mapped<T>(block: () => Promise<T>): Promise<T> {
  try {
    return await block();
  } catch (error) {
    throw RainError.from(error);
  }
}
