import { TurnkeyError, TurnkeyRequestError } from "@turnkey/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canonicalContact,
  ETHEREUM_ACCOUNT,
  type ManagedTurnkeyClient,
  type ManagedTurnkeyConfig,
  ManagedTurnkeyProvider,
  resetManagedTurnkeyForTests,
  type SessionSync,
  type SessionSyncEvent,
  SOLANA_ACCOUNT,
} from "../src/internal";
import { EVM, mockTurnkeyClient, SOL } from "./helpers";

const BASE = "https://api-dev.rain.xyz";
const DEVICE_KEY = "02device";
const VERIFICATION_TOKEN = `header.${btoa(
  JSON.stringify({ id: "vt-1", public_key: DEVICE_KEY, contact: "new@rain.xyz" }),
)}.signature`;
const LOGIN_MESSAGE = '{"login":{"publicKey":"02device"},"tokenId":"vt-1","type":"USAGE_TYPE_LOGIN"}';
const signupMessage = (contact: string) =>
  `{"signupV2":{"apiKeys":[],"authenticators":[],"oauthProviders":[],${contact}},"tokenId":"vt-1","type":"USAGE_TYPE_SIGNUP"}`;
const signature = (message: string) => ({
  publicKey: DEVICE_KEY,
  scheme: "CLIENT_SIGNATURE_SCHEME_API_P256",
  message,
  signature: `signed:${message.length}`,
});
const ATTESTATION = {
  credentialId: "cred-1",
  clientDataJson: "client-data",
  attestationObject: "attestation-object",
  transports: ["AUTHENTICATOR_TRANSPORT_INTERNAL"],
};
const now = () => Math.floor(Date.now() / 1000);
const SESSION = {
  provider: "rain",
  sessionToken: "jwt",
  expiresAt: "2026-10-20T15:00:00.000Z",
  providerUserId: "sub-org-1",
  walletAddress: EVM,
  solanaAddress: SOL,
};
const SECOND_MESSAGE = '{"login":{"publicKey":"02device"},"tokenId":"vt-kept","type":"USAGE_TYPE_LOGIN"}';
const secondCodeRequired = (contactType = "phone", maskedContact = "+1 ••• ••• 4567") => ({
  secondCodeRequired: { contactType, maskedContact },
  clientSignatureMessage: SECOND_MESSAGE,
});

interface Reply {
  status: number;
  body: unknown;
}

function fakeRainApi() {
  const calls: { path: string; token: string; body: unknown }[] = [];
  const queued = new Map<string, Reply[]>();
  const defaults: Record<string, Reply> = {
    "/otp/init": { status: 200, body: { otpId: "otp-1", otpEncryptionTargetBundle: "target" } },
    "/otp/verify": { status: 200, body: { verificationToken: VERIFICATION_TOKEN } },
    "/signup": { status: 200, body: { subOrganizationId: "sub-org-1" } },
    "/login": { status: 200, body: SESSION },
    "/signup/passkey": { status: 200, body: { subOrganizationId: "sub-org-2" } },
  };
  const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
    const path = url.replace(`${BASE}/v1/issuing/embedded-wallets`, "");
    const headers = init?.headers as Record<string, string>;
    calls.push({
      path,
      token: headers.Authorization!.replace("Bearer ", ""),
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    });
    const reply = queued.get(path)?.shift() ?? defaults[path]!;
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
  return {
    calls,
    fetchFn,
    paths: () => calls.map((call) => call.path),
    reply(path: string, status: number, message: string) {
      queued.set(path, [...(queued.get(path) ?? []), { status, body: { statusCode: status, message } }]);
    },
    replyOk(path: string, body: unknown) {
      queued.set(path, [...(queued.get(path) ?? []), { status: 200, body }]);
    },
  };
}

function managedClient() {
  const base = mockTurnkeyClient();
  base.session = undefined;
  const signIn = async () => {
    base.session = {
      sessionType: "SESSION_TYPE_READ_WRITE",
      organizationId: "sub-org-1",
      userId: "user-1",
      expiry: now() + 900,
      token: "jwt",
    };
  };
  const client = Object.assign(base, {
    createApiKeyPair: vi.fn(async (_p?: unknown) => DEVICE_KEY),
    deleteApiKeyPair: vi.fn(async (_p: unknown) => undefined),
    signWithApiKey: vi.fn(async (p: { message: string }) => `signed:${p.message.length}`),
    storeSession: vi.fn(async (_p: unknown) => signIn()),
    createPasskey: vi.fn(async (_p?: unknown) => ({
      encodedChallenge: "challenge",
      attestation: ATTESTATION,
    })),
    loginWithPasskey: vi.fn(async (_p?: unknown) => {
      await signIn();
      return { sessionToken: "jwt", credentialId: "cred-1" };
    }),
    addPasskey: vi.fn(async (_p?: unknown) => ["authenticator-1"]),
    createWallet: vi.fn(async (_p: unknown) => "wallet-new"),
    createWalletAccounts: vi.fn(async (_p: unknown) => ["address"]),
    logout: vi.fn(async (_p?: unknown) => {
      base.session = undefined;
    }),
    clearUnusedKeyPairs: vi.fn(async () => undefined),
    overrideApiKeyStamper: vi.fn(async (_p: unknown) => undefined),
  });
  Object.assign(client.httpClient, {
    updateUserEmail: vi.fn(async (_p: unknown) => ({ userId: "user-1" })),
    updateUserPhoneNumber: vi.fn(async (_p: unknown) => ({ userId: "user-1" })),
    stampLogin: vi.fn(async (_p: unknown) => ({ session: "jwt-device" })),
  });
  return client as typeof client & {
    httpClient: typeof client.httpClient & {
      updateUserEmail: ReturnType<typeof vi.fn>;
      updateUserPhoneNumber: ReturnType<typeof vi.fn>;
      stampLogin: ReturnType<typeof vi.fn>;
    };
  };
}

type MockManagedClient = ReturnType<typeof managedClient>;

/** BroadcastChannel semantics: a tab never hears its own posts. */
function tabs() {
  const listeners = new Map<number, Set<(event: SessionSyncEvent) => void>>();
  let lock = Promise.resolve();
  let next = 0;
  return (): SessionSync & { posted: SessionSyncEvent[] } => {
    const id = next++;
    const mine = new Set<(event: SessionSyncEvent) => void>();
    listeners.set(id, mine);
    const posted: SessionSyncEvent[] = [];
    return {
      posted,
      post(event) {
        posted.push(event);
        for (const [tab, set] of listeners) if (tab !== id) for (const l of set) l(event);
      },
      subscribe(listener) {
        mine.add(listener);
        return () => mine.delete(listener);
      },
      exclusive(task) {
        const run = lock.then(task);
        lock = run.then(
          () => undefined,
          () => undefined,
        );
        return run;
      },
      close() {
        mine.clear();
      },
    };
  };
}

function hostTokens() {
  let minted = 0;
  return vi.fn(async (_contact: unknown): Promise<string> => `wat_${++minted}`);
}

function config(overrides: Partial<ManagedTurnkeyConfig> = {}): ManagedTurnkeyConfig {
  return { organizationId: "rain-org", rainApiBaseUrl: BASE, authTokenProvider: hostTokens(), ...overrides };
}

function managed(
  client: MockManagedClient = managedClient(),
  options: {
    passkeyDomain?: string;
    hostname?: string;
    onSessionExpired?: () => void;
    sync?: SessionSync & { posted: SessionSyncEvent[] };
    authTokenProvider?: ManagedTurnkeyConfig["authTokenProvider"];
  } = {},
) {
  const sync = options.sync ?? tabs()();
  const api = fakeRainApi();
  const tokens = options.authTokenProvider ?? hostTokens();
  const encrypt = vi.fn(
    async (code: string, target: string, publicKey: string) => `enc(${code},${target},${publicKey})`,
  );
  const provider = new ManagedTurnkeyProvider(
    config({
      authTokenProvider: tokens,
      passkeyDomain: options.passkeyDomain,
      onSessionExpired: options.onSessionExpired,
    }),
    {
      createClient: async () => client as unknown as ManagedTurnkeyClient,
      fetchFn: api.fetchFn as unknown as typeof fetch,
      encryptOtpCode: encrypt,
      sync,
      hostname: () => options.hostname,
      sleep: async () => {},
    },
  );
  return { provider, client, sync, api, tokens, encrypt };
}

afterEach(() => resetManagedTurnkeyForTests());

describe("contact canonicalization", () => {
  it.each([
    [{ email: "  User@Example.COM " }, "email", "user@example.com"],
    [{ phone: "+1 (555) 123-4567" }, "phone", "+15551234567"],
    [{ phone: "+44 20.7946.0958" }, "phone", "+442079460958"],
  ])("%j -> %s %s", (contact, kind, value) => {
    expect(canonicalContact(contact)).toEqual({ kind, value });
  });

  it.each([
    [{ email: "nope" }],
    [{ phone: "555-1234" }],
    [{ phone: "+1234" }],
    [{ phone: "+1 555 abc 4567" }],
    [{}],
  ])("rejects %j with RAIN_102", (contact) => {
    expect(() => canonicalContact(contact as never)).toThrow(expect.objectContaining({ code: "RAIN_102" }));
  });
});

describe("login codes", () => {
  it("signs a new user up then logs in on the same token and verification, in every tab", async () => {
    const open = tabs();
    const tab = managed(managedClient(), { sync: open() });
    const otherClient = managedClient();
    const other = managed(otherClient, { sync: open() });
    const otherStates: string[] = [];
    other.provider.authState.subscribe((s) => otherStates.push(s));

    await tab.provider.sendLoginCode({ email: " New@Rain.XYZ " });
    expect(tab.tokens).toHaveBeenCalledWith({ email: "new@rain.xyz" });
    expect(tab.api.calls[0]).toEqual({ path: "/otp/init", token: "wat_1", body: undefined });

    otherClient.session = { organizationId: "sub-org-1", userId: "user-1", expiry: now() + 900 } as never;
    tab.api.reply("/login", 404, "No wallet exists for this email or phone");
    await tab.provider.confirmLoginCode("123456");

    expect(tab.encrypt).toHaveBeenCalledWith("123456", "target", DEVICE_KEY);
    const login = { verificationToken: VERIFICATION_TOKEN, clientSignature: signature(LOGIN_MESSAGE) };
    expect(tab.api.calls.slice(1)).toEqual([
      {
        path: "/otp/verify",
        token: "wat_1",
        body: { otpId: "otp-1", encryptedOtpBundle: `enc(123456,target,${DEVICE_KEY})` },
      },
      { path: "/login", token: "wat_1", body: login },
      {
        path: "/signup",
        token: "wat_1",
        body: {
          verificationToken: VERIFICATION_TOKEN,
          clientSignature: signature(signupMessage('"email":"new@rain.xyz"')),
        },
      },
      { path: "/login", token: "wat_1", body: { ...login, subOrganizationId: "sub-org-1" } },
    ]);
    expect(tab.tokens).toHaveBeenCalledOnce();
    expect(tab.client.storeSession).toHaveBeenCalledWith({ sessionToken: "jwt" });
    expect(tab.client.deleteApiKeyPair).not.toHaveBeenCalled();
    expect(tab.client.createWalletAccounts).not.toHaveBeenCalled();
    expect(tab.provider.currentAuthState()).toBe("authenticated");
    expect(tab.provider.hasActiveSession()).toBe(true);
    expect(tab.sync.posted).toEqual(["signedIn"]);
    await vi.waitFor(() => expect(otherStates.at(-1)).toBe("authenticated"));
  });

  it("logs a returning user in by SMS and backfills a missing Solana account on the same seed", async () => {
    const client = managedClient();
    client.fetchWallets.mockResolvedValue([
      {
        walletId: "legacy",
        source: "embedded",
        accounts: [{ addressFormat: "ADDRESS_FORMAT_ETHEREUM", address: EVM }],
      },
    ]);
    const { provider, api, tokens } = managed(client);
    await provider.sendLoginCode({ phone: "+1 555 123 4567" });
    expect(tokens).toHaveBeenCalledWith({ phone: "+15551234567" });
    expect(await provider.confirmLoginCode("000000")).toEqual({ type: "signedIn" });
    expect(api.paths()).toEqual(["/otp/init", "/otp/verify", "/login"]);
    expect(client.createWalletAccounts).toHaveBeenCalledWith({
      walletId: "legacy",
      accounts: [SOLANA_ACCOUNT],
    });
  });

  it("signs a new phone user up with the phone number in the signup message", async () => {
    const { provider, api } = managed();
    api.reply("/login", 404, "No wallet exists for this email or phone");
    await provider.sendLoginCode({ phone: "+15551234567" });
    await provider.confirmLoginCode("000000");
    expect(api.calls.find((call) => call.path === "/signup")?.body).toMatchObject({
      clientSignature: signature(signupMessage('"phoneNumber":"+15551234567"')),
    });
  });

  it("creates the one-seed wallet for an account with none", async () => {
    const client = managedClient();
    client.fetchWallets.mockResolvedValue([]);
    const { provider } = managed(client);
    await provider.sendLoginCode({ email: "a@b.co" });
    await provider.confirmLoginCode("000000");
    expect(client.createWallet).toHaveBeenCalledWith({
      walletName: "Wallet",
      accounts: [ETHEREUM_ACCOUNT, SOLANA_ACCOUNT],
      mnemonicLength: 12,
    });
  });

  it("keeps the challenge on a wrong code so the user can retype it, with a fresh device key", async () => {
    const { provider, api, client } = managed();
    api.reply("/otp/verify", 400, "Invalid or expired code");
    await provider.sendLoginCode({ email: "a@b.co" });
    await expect(provider.confirmLoginCode("111111")).rejects.toMatchObject({ code: "RAIN_203" });
    expect(client.deleteApiKeyPair).toHaveBeenCalledWith({ publicKey: DEVICE_KEY });
    expect(provider.currentAuthState()).not.toBe("authenticated");
    await provider.confirmLoginCode("123456");
    expect(api.paths().filter((path) => path === "/otp/init")).toHaveLength(1);
    expect(client.createApiKeyPair).toHaveBeenCalledTimes(2);
    expect(provider.currentAuthState()).toBe("authenticated");
  });

  it("asks the host for a new token once when Rain rejects one", async () => {
    const { provider, api, tokens } = managed();
    await provider.sendLoginCode({ email: "a@b.co" });
    api.reply("/otp/verify", 401, "Token expired");
    await provider.confirmLoginCode("123456");
    expect(tokens).toHaveBeenNthCalledWith(2, { email: "a@b.co" });
    expect(api.calls.map((call) => `${call.path} ${call.token}`)).toEqual([
      "/otp/init wat_1",
      "/otp/verify wat_1",
      "/otp/verify wat_2",
      "/login wat_2",
    ]);

    const again = managed();
    again.api.reply("/otp/init", 401, "Token expired");
    again.api.reply("/otp/init", 401, "Token revoked");
    await expect(again.provider.sendLoginCode({ email: "a@b.co" })).rejects.toMatchObject({
      code: "RAIN_202",
    });
    expect(again.tokens).toHaveBeenCalledTimes(2);
  });

  it("never retries a tenant refusal and needs a new code after a failed login", async () => {
    const { provider, api, client, tokens } = managed();
    api.reply("/otp/init", 401, "Invalid tenant");
    await expect(provider.sendLoginCode({ email: "a@b.co" })).rejects.toMatchObject({ code: "RAIN_202" });
    expect(tokens).toHaveBeenCalledOnce();

    await provider.sendLoginCode({ email: "a@b.co" });
    api.reply("/login", 503, "Embedded wallets are not configured");
    await expect(provider.confirmLoginCode("123456")).rejects.toMatchObject({ code: "RAIN_501" });
    expect(client.deleteApiKeyPair).toHaveBeenCalledWith({ publicKey: DEVICE_KEY });
    expect(client.storeSession).not.toHaveBeenCalled();
    await expect(provider.confirmLoginCode("123456")).rejects.toMatchObject({ code: "RAIN_102" });
  });

  it("rejects a missing token from the host and passes the host's own failure through", async () => {
    const empty = managed(managedClient(), { authTokenProvider: async () => " " });
    await expect(empty.provider.sendLoginCode({ email: "a@b.co" })).rejects.toMatchObject({
      code: "RAIN_102",
    });
    expect(empty.api.fetchFn).not.toHaveBeenCalled();
    const offline = managed(managedClient(), {
      authTokenProvider: async () => {
        throw new TypeError("Failed to fetch");
      },
    });
    await expect(offline.provider.sendLoginCode({ email: "a@b.co" })).rejects.toMatchObject({
      code: "RAIN_301",
    });
  });

  it("refuses to confirm without a requested code, and rejects a malformed contact before any call", async () => {
    const { provider, api, tokens } = managed();
    await expect(provider.confirmLoginCode("123456")).rejects.toMatchObject({ code: "RAIN_102" });
    await expect(provider.sendLoginCode({ phone: "12" })).rejects.toMatchObject({ code: "RAIN_102" });
    expect(tokens).not.toHaveBeenCalled();
    expect(api.fetchFn).not.toHaveBeenCalled();
  });
});

describe("two-code login", () => {
  it.each([
    ["email first", { email: "a@b.co" }, "phone", "+1 ••• ••• 4567"],
    ["phone first", { phone: "+15551234567" }, "email", "a•••@b.co"],
  ])("%s: signs in on the first code's key and token", async (_name, contact, type, masked) => {
    const { provider, api, client, encrypt, tokens } = managed();
    api.replyOk("/otp/verify", secondCodeRequired(type, masked));
    api.replyOk("/otp/verify", SESSION);
    await provider.sendLoginCode(contact);

    expect(await provider.confirmLoginCode("111111")).toEqual({
      type: "secondCodeRequired",
      contact: { type, masked },
    });
    expect(provider.currentAuthState()).not.toBe("authenticated");
    expect(client.storeSession).not.toHaveBeenCalled();

    await provider.sendSecondLoginCode();
    await provider.confirmSecondLoginCode("222222");

    expect(client.createApiKeyPair).toHaveBeenCalledOnce();
    expect(encrypt).toHaveBeenNthCalledWith(2, "222222", "target", DEVICE_KEY);
    expect(api.calls.map((call) => `${call.path} ${call.token}`)).toEqual([
      "/otp/init wat_1",
      "/otp/verify wat_1",
      "/otp/init wat_1",
      "/otp/verify wat_1",
    ]);
    expect(api.calls[2]!.body).toBeUndefined();
    expect(api.calls[3]!.body).toEqual({
      otpId: "otp-1",
      encryptedOtpBundle: `enc(222222,target,${DEVICE_KEY})`,
      clientSignature: signature(SECOND_MESSAGE),
    });
    expect(tokens).toHaveBeenCalledOnce();
    expect(client.deleteApiKeyPair).not.toHaveBeenCalled();
    expect(client.storeSession).toHaveBeenCalledWith({ sessionToken: "jwt" });
    expect(provider.currentAuthState()).toBe("authenticated");
  });

  it.each([
    ["names another key", SECOND_MESSAGE.replace(DEVICE_KEY, "02other")],
    ["is not a login", SECOND_MESSAGE.replace("USAGE_TYPE_LOGIN", "USAGE_TYPE_SIGNUP")],
    ["has no login payload", '{"type":"USAGE_TYPE_LOGIN"}'],
    ["is not JSON", "not json"],
  ])("refuses to sign a second-code message that %s", async (_case, clientSignatureMessage) => {
    const { provider, api, client } = managed();
    api.replyOk("/otp/verify", { ...secondCodeRequired(), clientSignatureMessage });
    await provider.sendLoginCode({ email: "a@b.co" });
    await expect(provider.confirmLoginCode("111111")).rejects.toMatchObject({ code: "RAIN_502" });
    expect(client.signWithApiKey).not.toHaveBeenCalled();
    expect(client.deleteApiKeyPair).toHaveBeenCalledWith({ publicKey: DEVICE_KEY });
  });

  it("keeps the attempt and the key on a wrong second code", async () => {
    const { provider, api, client } = managed();
    api.replyOk("/otp/verify", secondCodeRequired());
    api.reply("/otp/verify", 400, "Invalid or expired code");
    api.replyOk("/otp/verify", SESSION);
    await provider.sendLoginCode({ email: "a@b.co" });
    await provider.confirmLoginCode("111111");
    await provider.sendSecondLoginCode();
    await expect(provider.confirmSecondLoginCode("000000")).rejects.toMatchObject({ code: "RAIN_203" });
    expect(client.deleteApiKeyPair).not.toHaveBeenCalled();
    await provider.confirmSecondLoginCode("222222");
    expect(provider.currentAuthState()).toBe("authenticated");
  });

  it("confirms against the newest second code after a resend", async () => {
    const { provider, api } = managed();
    for (const otpId of ["otp-1", "otp-2", "otp-3"]) {
      api.replyOk("/otp/init", { otpId, otpEncryptionTargetBundle: "target" });
    }
    api.replyOk("/otp/verify", secondCodeRequired());
    api.replyOk("/otp/verify", SESSION);
    await provider.sendLoginCode({ email: "a@b.co" });
    await provider.confirmLoginCode("111111");
    await provider.sendSecondLoginCode();
    await provider.sendSecondLoginCode();
    await provider.confirmSecondLoginCode("222222");
    expect(api.calls.at(-1)?.body).toMatchObject({ otpId: "otp-3" });
  });

  it("ends the attempt and deletes the key on any other refusal", async () => {
    const { provider, api, client } = managed();
    api.replyOk("/otp/verify", secondCodeRequired());
    api.reply("/otp/verify", 400, "Too many attempts; start again");
    await provider.sendLoginCode({ email: "a@b.co" });
    await provider.confirmLoginCode("111111");
    await provider.sendSecondLoginCode();
    await expect(provider.confirmSecondLoginCode("000000")).rejects.toMatchObject({ code: "RAIN_501" });
    expect(client.deleteApiKeyPair).toHaveBeenCalledWith({ publicKey: DEVICE_KEY });
    await expect(provider.confirmSecondLoginCode("222222")).rejects.toMatchObject({ code: "RAIN_102" });
    await expect(provider.sendSecondLoginCode()).rejects.toMatchObject({ code: "RAIN_102" });
  });

  it("never renews the token mid-attempt: a rejected token ends it", async () => {
    const { provider, api, client, tokens } = managed();
    api.replyOk("/otp/init", { otpId: "otp-1", otpEncryptionTargetBundle: "target" });
    api.reply("/otp/init", 401, "Token expired");
    api.replyOk("/otp/verify", secondCodeRequired());
    await provider.sendLoginCode({ email: "a@b.co" });
    await provider.confirmLoginCode("111111");
    await expect(provider.sendSecondLoginCode()).rejects.toMatchObject({ code: "RAIN_202" });
    expect(tokens).toHaveBeenCalledOnce();
    expect(client.deleteApiKeyPair).toHaveBeenCalledWith({ publicKey: DEVICE_KEY });
    await expect(provider.sendSecondLoginCode()).rejects.toMatchObject({ code: "RAIN_102" });
  });

  it("refuses the second-code calls out of order", async () => {
    const { provider, api } = managed();
    await expect(provider.sendSecondLoginCode()).rejects.toMatchObject({ code: "RAIN_102" });
    await expect(provider.confirmSecondLoginCode("222222")).rejects.toMatchObject({ code: "RAIN_102" });
    api.replyOk("/otp/verify", secondCodeRequired());
    await provider.sendLoginCode({ email: "a@b.co" });
    await provider.confirmLoginCode("111111");
    await expect(provider.confirmSecondLoginCode("222222")).rejects.toMatchObject({ code: "RAIN_102" });
    await expect(provider.confirmLoginCode("111111")).rejects.toMatchObject({ code: "RAIN_102" });
  });

  it("drops a pending attempt and its key on a new login code or a logout, clearing unused keys", async () => {
    const { provider, api, client } = managed();
    api.replyOk("/otp/verify", secondCodeRequired());
    await provider.sendLoginCode({ email: "a@b.co" });
    await provider.confirmLoginCode("111111");
    await provider.sendLoginCode({ email: "a@b.co" });
    expect(client.deleteApiKeyPair).toHaveBeenCalledWith({ publicKey: DEVICE_KEY });
    expect(client.clearUnusedKeyPairs).toHaveBeenCalledTimes(2);
    await expect(provider.sendSecondLoginCode()).rejects.toMatchObject({ code: "RAIN_102" });

    api.replyOk("/otp/verify", secondCodeRequired());
    await provider.confirmLoginCode("111111");
    await provider.logout();
    await vi.waitFor(() => expect(client.deleteApiKeyPair).toHaveBeenCalledTimes(2));
    await expect(provider.sendSecondLoginCode()).rejects.toMatchObject({ code: "RAIN_102" });
  });

  it("drops a pending attempt and its key when a passkey signs in instead", async () => {
    const { provider, api, client } = managed(managedClient(), {
      passkeyDomain: "localhost",
      hostname: "localhost",
    });
    api.replyOk("/otp/verify", secondCodeRequired());
    await provider.sendLoginCode({ email: "a@b.co" });
    await provider.confirmLoginCode("111111");
    await provider.loginWithPasskey();
    await vi.waitFor(() => expect(client.deleteApiKeyPair).toHaveBeenCalledWith({ publicKey: DEVICE_KEY }));
    await expect(provider.sendSecondLoginCode()).rejects.toMatchObject({ code: "RAIN_102" });
  });

  it("drops a pending attempt when another tab signs in, but not when it refreshes", async () => {
    const open = tabs();
    const tab = managed(managedClient(), { sync: open() });
    const other = managed(managedClient(), { sync: open() });
    tab.api.replyOk("/otp/verify", secondCodeRequired());
    await tab.provider.sendLoginCode({ email: "a@b.co" });
    await tab.provider.confirmLoginCode("111111");

    other.sync.post("refreshed");
    await tab.provider.sendSecondLoginCode();
    expect(tab.client.deleteApiKeyPair).not.toHaveBeenCalled();

    await other.provider.sendLoginCode({ email: "a@b.co" });
    await other.provider.confirmLoginCode("111111");
    await vi.waitFor(() =>
      expect(tab.client.deleteApiKeyPair).toHaveBeenCalledWith({ publicKey: DEVICE_KEY }),
    );
    await expect(tab.provider.confirmSecondLoginCode("222222")).rejects.toMatchObject({ code: "RAIN_102" });
  });
});

describe("passkeys", () => {
  it("are off without a passkeyDomain, and refuse a page outside it", async () => {
    await expect(managed().provider.loginWithPasskey()).rejects.toMatchObject({ code: "RAIN_102" });
    const mismatch = managed(managedClient(), { passkeyDomain: "example.com", hostname: "evil-example.com" });
    await expect(mismatch.provider.signUpWithPasskey()).rejects.toMatchObject({ code: "RAIN_102" });
    const ssr = managed(managedClient(), { passkeyDomain: "example.com" });
    await expect(ssr.provider.addPasskey()).rejects.toMatchObject({ code: "RAIN_102" });
    expect(mismatch.client.createPasskey).not.toHaveBeenCalled();
  });

  it("log in on a subdomain of the relying party and provision", async () => {
    const { provider, client, api } = managed(managedClient(), {
      passkeyDomain: "example.com",
      hostname: "app.example.com",
    });
    await provider.loginWithPasskey();
    expect(client.loginWithPasskey).toHaveBeenCalledOnce();
    expect(provider.currentAuthState()).toBe("authenticated");
    expect(client.fetchWallets).toHaveBeenCalled();
    expect(api.fetchFn).not.toHaveBeenCalled();
  });

  it("sign up through rain-api on a contact-less token, then sign in with the device key", async () => {
    const { provider, client, api, tokens } = managed(managedClient(), {
      passkeyDomain: "localhost",
      hostname: "localhost",
    });
    client.createApiKeyPair.mockResolvedValueOnce(DEVICE_KEY).mockResolvedValueOnce("02session");
    await provider.signUpWithPasskey();
    expect(client.createPasskey).toHaveBeenCalledOnce();
    expect(tokens).toHaveBeenCalledWith(null);
    expect(api.calls).toEqual([
      {
        path: "/signup/passkey",
        token: "wat_1",
        body: { challenge: "challenge", attestation: ATTESTATION, publicKey: DEVICE_KEY },
      },
    ]);
    expect(client.overrideApiKeyStamper.mock.calls).toEqual([
      [{ temporaryPublicKey: DEVICE_KEY }],
      [{ temporaryPublicKey: "" }],
    ]);
    expect(client.httpClient.stampLogin).toHaveBeenCalledWith({
      publicKey: "02session",
      organizationId: "sub-org-2",
    });
    expect(client.storeSession).toHaveBeenCalledWith({ sessionToken: "jwt-device" });
    expect(client.loginWithPasskey).not.toHaveBeenCalled();
    expect(client.deleteApiKeyPair.mock.calls).toEqual([[{ publicKey: DEVICE_KEY }]]);
    expect(provider.currentAuthState()).toBe("authenticated");
  });

  it.each([
    [
      "Turnkey refuses the device key",
      async (): Promise<never> => {
        throw new TurnkeyRequestError({ code: 5, message: "api key not found", details: null });
      },
    ],
    ["the device-key login returns no session", async () => ({ activity: {} }) as never],
  ])("fall back to the passkey when %s", async (_case, stampLogin) => {
    const client = managedClient();
    client.createApiKeyPair.mockResolvedValueOnce(DEVICE_KEY).mockResolvedValueOnce("02session");
    client.httpClient.stampLogin.mockImplementation(stampLogin);
    const { provider } = managed(client, { passkeyDomain: "localhost", hostname: "localhost" });
    await provider.signUpWithPasskey();
    expect(client.storeSession).not.toHaveBeenCalled();
    expect(client.loginWithPasskey).toHaveBeenCalledWith({ organizationId: "sub-org-2" });
    expect(client.deleteApiKeyPair.mock.calls).toEqual([
      [{ publicKey: "02session" }],
      [{ publicKey: DEVICE_KEY }],
    ]);
    expect(client.overrideApiKeyStamper).toHaveBeenLastCalledWith({ temporaryPublicKey: "" });
    expect(provider.currentAuthState()).toBe("authenticated");
  });

  it.each([
    ["the request fails", new TypeError("Failed to fetch"), "RAIN_301"],
    ["Turnkey times out", new TurnkeyRequestError({ code: 4, message: "x", details: null }), "RAIN_301"],
    ["Turnkey rate-limits", new TurnkeyRequestError({ code: 8, message: "x", details: null }), "RAIN_501"],
  ])("throw when %s on the device-key login, leaving no key behind", async (_case, error, code) => {
    const client = managedClient();
    client.createApiKeyPair.mockResolvedValueOnce(DEVICE_KEY).mockResolvedValueOnce("02session");
    client.httpClient.stampLogin.mockRejectedValue(error);
    const { provider } = managed(client, { passkeyDomain: "localhost", hostname: "localhost" });
    await expect(provider.signUpWithPasskey()).rejects.toMatchObject({ code });
    expect(client.loginWithPasskey).not.toHaveBeenCalled();
    expect(client.deleteApiKeyPair.mock.calls).toEqual([
      [{ publicKey: "02session" }],
      [{ publicKey: DEVICE_KEY }],
    ]);
    expect(client.overrideApiKeyStamper).toHaveBeenLastCalledWith({ temporaryPublicKey: "" });
  });

  it("refuse over a live session before the ceremony, and clear an expired one first", async () => {
    const client = managedClient();
    const { provider } = managed(client, { passkeyDomain: "example.com", hostname: "example.com" });
    client.session = { organizationId: "o", userId: "u", expiry: now() + 600 } as never;
    await expect(provider.loginWithPasskey()).rejects.toMatchObject({ code: "RAIN_102" });
    expect(client.loginWithPasskey).not.toHaveBeenCalled();

    client.session = { organizationId: "o", userId: "u", expiry: now() - 10 } as never;
    await provider.signUpWithPasskey();
    expect(client.logout).toHaveBeenCalledOnce();
    expect(client.createPasskey).toHaveBeenCalledOnce();
  });

  it("map a dismissed browser prompt to userRejected", async () => {
    const client = managedClient();
    client.loginWithPasskey.mockRejectedValue(
      new TurnkeyError(
        "Unable to log in",
        "PASSKEY_LOGIN_AUTH_ERROR" as never,
        new DOMException("dismissed", "NotAllowedError"),
      ),
    );
    const { provider } = managed(client, { passkeyDomain: "example.com", hostname: "example.com" });
    await expect(provider.loginWithPasskey()).rejects.toMatchObject({ code: "RAIN_401" });
  });

  it("add to the current account only with a session", async () => {
    const client = managedClient();
    const { provider } = managed(client, { passkeyDomain: "example.com", hostname: "example.com" });
    await expect(provider.addPasskey()).rejects.toMatchObject({ code: "RAIN_201" });
    client.session = { organizationId: "o", userId: "u", expiry: now() + 600 } as never;
    await provider.addPasskey();
    expect(client.addPasskey).toHaveBeenCalledOnce();
  });
});

describe("contact attach", () => {
  it("needs a live session, verifies through rain-api, and attaches the canonical contact", async () => {
    const client = managedClient();
    const { provider, api, tokens } = managed(client);
    await expect(provider.sendContactVerificationCode({ phone: "+1 555 123 4567" })).rejects.toMatchObject({
      code: "RAIN_201",
    });
    expect(tokens).not.toHaveBeenCalled();
    client.session = { organizationId: "o", userId: "u", expiry: now() + 600 } as never;
    await provider.sendContactVerificationCode({ phone: "+1 555 123 4567" });
    expect(tokens).toHaveBeenCalledWith({ phone: "+15551234567" });
    api.reply("/otp/verify", 400, "Invalid or expired code");
    await expect(provider.confirmContactVerification("999999")).rejects.toMatchObject({ code: "RAIN_203" });
    await provider.confirmContactVerification("123456");
    expect(client.httpClient.updateUserPhoneNumber).toHaveBeenCalledWith({
      organizationId: "o",
      userId: "u",
      userPhoneNumber: "+15551234567",
      verificationToken: VERIFICATION_TOKEN,
    });
    expect(api.paths()).toEqual(["/otp/init", "/otp/verify", "/otp/verify"]);
    expect(client.deleteApiKeyPair).toHaveBeenCalledTimes(2);
    expect(client.storeSession).not.toHaveBeenCalled();
    await expect(provider.confirmContactVerification("123456")).rejects.toMatchObject({ code: "RAIN_102" });
  });

  it("keeps the attach challenge apart from a login challenge", async () => {
    const client = managedClient();
    const { provider } = managed(client);
    client.session = { organizationId: "o", userId: "u", expiry: now() + 600 } as never;
    await provider.sendContactVerificationCode({ email: "Second@Rain.xyz" });
    await expect(provider.confirmLoginCode("123456")).rejects.toMatchObject({ code: "RAIN_102" });
    await provider.confirmContactVerification("123456");
    expect(client.httpClient.updateUserEmail).toHaveBeenCalledWith({
      organizationId: "o",
      userId: "u",
      userEmail: "second@rain.xyz",
      verificationToken: VERIFICATION_TOKEN,
    });
  });

  it("refuses a contact that belongs to a two-code account, without attaching it", async () => {
    const client = managedClient();
    client.session = { organizationId: "o", userId: "u", expiry: now() + 600 } as never;
    const { provider, api } = managed(client);
    api.replyOk("/otp/verify", secondCodeRequired("email", "s•••@rain.xyz"));
    await provider.sendContactVerificationCode({ phone: "+15551234567" });
    await expect(provider.confirmContactVerification("123456")).rejects.toMatchObject({
      code: "RAIN_202",
      message: expect.stringContaining("belongs to another account"),
    });
    expect(client.httpClient.updateUserPhoneNumber).not.toHaveBeenCalled();
    expect(client.deleteApiKeyPair).toHaveBeenCalledWith({ publicKey: DEVICE_KEY });
    await expect(provider.confirmContactVerification("123456")).rejects.toMatchObject({ code: "RAIN_102" });
  });

  it("refuses a contact another saved wallet signs in with, and re-attaches one this account owns", async () => {
    const client = managedClient();
    client.session = { organizationId: "o", userId: "u", expiry: now() + 600 } as never;
    const { provider, api } = managed(client);
    api.replyOk("/otp/verify", { verificationToken: VERIFICATION_TOKEN, walletSubOrganizationId: "other" });
    await provider.sendContactVerificationCode({ email: "second@rain.xyz" });
    await expect(provider.confirmContactVerification("123456")).rejects.toMatchObject({
      code: "RAIN_202",
      message: expect.stringContaining("belongs to another account"),
    });
    expect(client.httpClient.updateUserEmail).not.toHaveBeenCalled();
    expect(client.deleteApiKeyPair).toHaveBeenCalledWith({ publicKey: DEVICE_KEY });

    api.replyOk("/otp/verify", { verificationToken: VERIFICATION_TOKEN, walletSubOrganizationId: "o" });
    await provider.sendContactVerificationCode({ email: "second@rain.xyz" });
    await provider.confirmContactVerification("123456");
    expect(client.httpClient.updateUserEmail).toHaveBeenCalledOnce();
  });

  it("surfaces RAIN_501 when Turnkey does not confirm the contact update", async () => {
    const client = managedClient();
    client.session = { organizationId: "o", userId: "u", expiry: now() + 600 } as never;
    client.httpClient.updateUserEmail.mockResolvedValueOnce({} as never);
    const { provider } = managed(client);
    await provider.sendContactVerificationCode({ email: "second@rain.xyz" });
    await expect(provider.confirmContactVerification("123456")).rejects.toMatchObject({ code: "RAIN_501" });
    expect(client.deleteApiKeyPair).toHaveBeenCalledWith({ publicKey: DEVICE_KEY });
  });
});

describe("logout and lifecycle", () => {
  it("logs out in every tab without firing onSessionExpired", async () => {
    const open = tabs();
    const onSessionExpired = vi.fn();
    const client = managedClient();
    const tab = managed(client, { onSessionExpired, sync: open() });
    const other = managed(client, { onSessionExpired, sync: open() });
    const otherStates: string[] = [];
    other.provider.authState.subscribe((s) => otherStates.push(s));

    await tab.provider.sendLoginCode({ email: "a@b.co" });
    await tab.provider.confirmLoginCode("123456");
    await vi.waitFor(() => expect(otherStates.at(-1)).toBe("authenticated"));

    await tab.provider.logout();
    expect(client.logout).toHaveBeenCalledOnce();
    expect(tab.provider.currentAuthState()).toBe("unauthenticated");
    expect(otherStates.at(-1)).toBe("unauthenticated");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onSessionExpired).not.toHaveBeenCalled();

    await tab.provider.logout();
    expect(client.logout).toHaveBeenCalledOnce();
  });

  it("refreshes under the cross-tab lock and tells the other tabs", async () => {
    const client = managedClient();
    client.session = { organizationId: "o", userId: "u", expiry: now() + 600 } as never;
    const sync = tabs()();
    const exclusive = vi.spyOn(sync, "exclusive");
    const { provider } = managed(client, { sync });
    await provider.refreshSession();
    expect(exclusive).toHaveBeenCalledOnce();
    expect(client.refreshSession).toHaveBeenCalledOnce();
    expect(sync.posted).toEqual(["refreshed"]);
  });

  it("restores a stored session and re-checks provisioning", async () => {
    const client = managedClient();
    client.session = { organizationId: "o", userId: "u", expiry: now() + 600 } as never;
    client.fetchWallets.mockResolvedValue([
      {
        walletId: "w",
        source: "embedded",
        accounts: [{ addressFormat: "ADDRESS_FORMAT_SOLANA", address: SOL }],
      },
    ]);
    const { provider } = managed(client);
    expect(provider.currentAuthState()).toBe("loading");
    await provider.awaitSessionRestore();
    expect(provider.hasActiveSession()).toBe(true);
    expect(client.createWalletAccounts).toHaveBeenCalledWith({ walletId: "w", accounts: [ETHEREUM_ACCOUNT] });
  });

  it("close is terminal for auth and export", async () => {
    const client = managedClient();
    client.session = { organizationId: "o", userId: "u", expiry: now() + 600 } as never;
    const { provider } = managed(client);
    await provider.awaitSessionRestore();
    provider.close();
    expect(provider.currentAuthState()).toBe("unauthenticated");
    expect(provider.hasActiveSession()).toBe(false);
    await expect(provider.sendLoginCode({ email: "a@b.co" })).rejects.toMatchObject({ code: "RAIN_102" });
    await expect(provider.logout()).rejects.toMatchObject({ code: "RAIN_102" });
    await expect(provider.exportRecoveryPhraseValue()).rejects.toMatchObject({ code: "RAIN_102" });
  });

  it("allows one backend configuration per page and creates no client at construction", async () => {
    const first = new ManagedTurnkeyProvider(config());
    const second = new ManagedTurnkeyProvider(config({ organizationId: "other-org" }));
    await expect(second.logout()).rejects.toMatchObject({
      code: "RAIN_102",
      message: expect.stringContaining("already configured"),
    });
    first.close();
    second.close();
  });

  it.each([
    ["no organizationId", { organizationId: "" }],
    ["a non-URL base", { rainApiBaseUrl: "api-dev.rain.xyz" }],
    ["a non-http base", { rainApiBaseUrl: "ftp://api-dev.rain.xyz" }],
    ["an http base", { rainApiBaseUrl: "http://api-dev.rain.xyz" }],
    ["an http export frame", { exportFrameUrl: "http://export.turnkey.com" }],
    ["no token provider", { authTokenProvider: undefined as never }],
    ["an invalid session policy", { sessionPolicy: { maxRetryDelayMs: 1, initialRetryDelayMs: 5 } }],
  ])("rejects %s at construction", (_name, overrides) => {
    expect(() => new ManagedTurnkeyProvider(config(overrides))).toThrow(
      expect.objectContaining({ code: "RAIN_102" }),
    );
  });
});
