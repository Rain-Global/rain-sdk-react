import { type InitOtpResult, OtpType, TurnkeyClient } from "@turnkey/core";
import { SampleLog } from "./SampleLog";

/*
 * Bring-your-own Turnkey: the host authenticates with `@turnkey/core` itself and hands Rain the
 * authenticated client. This is the host's code, not the SDK's; the Rain Wallet mode shows the
 * SDK-owned alternative.
 */

const TAG = "Turnkey.auth";
const SESSION_MIN_REMAINING_SECONDS = 30;
const WALLET_ACCOUNTS = ["ADDRESS_FORMAT_ETHEREUM", "ADDRESS_FORMAT_SOLANA"] as const;

let configured: { key: string; client: Promise<TurnkeyClient> } | undefined;

function requireConfigured(): Promise<TurnkeyClient> {
  if (!configured) throw new Error("Enter the Turnkey organization and auth proxy config ids first");
  return configured.client;
}

export const TurnkeyAuthSample = {
  /**
   * Builds the page's one Turnkey client. Its session storage is shared by the origin, so switching
   * organizations needs a reload.
   */
  configure(organizationId: string, authProxyConfigId: string): Promise<TurnkeyClient> {
    const key = `${organizationId}|${authProxyConfigId}`;
    if (configured && configured.key !== key) {
      throw new Error("Turnkey is already configured with other ids on this page; reload to switch");
    }
    if (!configured) {
      SampleLog.i(
        TAG,
        `configure org=${SampleLog.mask(organizationId)} proxy=${SampleLog.mask(authProxyConfigId)}`,
      );
      const client = (async () => {
        const instance = new TurnkeyClient({ organizationId, authProxyConfigId });
        await instance.init();
        return instance;
      })();
      configured = { key, client };
      client.catch(() => {
        if (configured?.client === client) configured = undefined;
      });
    }
    return configured.client;
  },

  async hasActiveSession(): Promise<boolean> {
    if (!configured) return false;
    const session = await (await configured.client).getSession();
    return !!session && session.expiry - Date.now() / 1000 > SESSION_MIN_REMAINING_SECONDS;
  },

  async sendEmailOtp(email: string): Promise<InitOtpResult> {
    const client = await requireConfigured();
    SampleLog.i(TAG, "sending email code");
    return client.initOtp({ otpType: OtpType.Email, contact: email.trim().toLowerCase() });
  },

  /** Logs in or signs up. A new account gets one wallet with an Ethereum and a Solana account. */
  async verifyEmailOtp(code: string, email: string, challenge: InitOtpResult): Promise<void> {
    const client = await requireConfigured();
    const result = await client.completeOtp({
      otpId: challenge.otpId,
      otpCode: code.trim(),
      otpEncryptionTargetBundle: challenge.otpEncryptionTargetBundle,
      contact: email.trim().toLowerCase(),
      otpType: OtpType.Email,
      createSubOrgParams: {
        customWallet: { walletName: "Default Wallet", walletAccounts: walletAccountSpecs() },
      },
    });
    SampleLog.i(TAG, `completed ${result.action}`);
    await TurnkeyAuthSample.ensureWallets();
  },

  /** Creates a wallet for an account that has none (older accounts). Returns true if one was created. */
  async ensureWallets(): Promise<boolean> {
    const client = await requireConfigured();
    const wallets = await client.fetchWallets();
    if (wallets.length > 0) return false;
    await client.createWallet({ walletName: "Default Wallet", accounts: [...WALLET_ACCOUNTS] });
    SampleLog.i(TAG, "created wallet");
    return true;
  },

  async logout(): Promise<void> {
    if (!configured) return;
    const client = await configured.client;
    if (await client.getSession()) await client.logout();
    SampleLog.i(TAG, "logged out");
  },
};

function walletAccountSpecs() {
  return [
    {
      curve: "CURVE_SECP256K1" as const,
      pathFormat: "PATH_FORMAT_BIP32" as const,
      path: "m/44'/60'/0'/0/0",
      addressFormat: "ADDRESS_FORMAT_ETHEREUM" as const,
    },
    {
      curve: "CURVE_ED25519" as const,
      pathFormat: "PATH_FORMAT_BIP32" as const,
      path: "m/44'/501'/0'/0'",
      addressFormat: "ADDRESS_FORMAT_SOLANA" as const,
    },
  ];
}
