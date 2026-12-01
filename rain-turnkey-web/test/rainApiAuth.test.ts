import { RainError } from "@rainxyz/core";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { RainApiAuthBackend, RainApiAuthError } from "../src/managed/RainApiAuthBackend";
import { registerTurnkeyErrorMapping } from "../src/TurnkeyErrorMapping";

const SIGNATURE = {
  publicKey: "02abc",
  scheme: "CLIENT_SIGNATURE_SCHEME_API_P256",
  message: "{}",
  signature: "sig",
} as const;

function backend(status: number, body: unknown) {
  const fetchFn = vi.fn(
    async (_url: string, _init?: RequestInit) =>
      new Response(typeof body === "string" ? body : JSON.stringify(body), { status }),
  );
  return {
    fetchFn,
    backend: new RainApiAuthBackend({
      baseUrl: "https://api-dev.rain.xyz/",
      fetchFn: fetchFn as unknown as typeof fetch,
    }),
    call: (index = 0) => {
      const [url, init] = fetchFn.mock.calls[index]!;
      return {
        url,
        method: init?.method,
        headers: init?.headers as Record<string, string>,
        body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      };
    },
  };
}

beforeAll(() => registerTurnkeyErrorMapping());

describe("rain-api auth requests", () => {
  it("refuses redirects", async () => {
    const t = backend(200, { otpId: "otp-1", otpEncryptionTargetBundle: "target" });
    await t.backend.initOtp("wat_1");
    expect(t.fetchFn.mock.calls[0]?.[1]?.redirect).toBe("error");
  });

  it("initOtp posts no body under the bearer token", async () => {
    const t = backend(200, { otpId: "otp-1", otpEncryptionTargetBundle: "target" });
    expect(await t.backend.initOtp("wat_1")).toEqual({ otpId: "otp-1", otpEncryptionTargetBundle: "target" });
    expect(t.call()).toEqual({
      url: "https://api-dev.rain.xyz/v1/issuing/embedded-wallets/otp/init",
      method: "POST",
      headers: { Authorization: "Bearer wat_1", Accept: "application/json" },
      body: undefined,
    });
  });

  it("verifyOtp, signup, login and passkey signup send exactly the documented bodies", async () => {
    const verify = backend(200, { verificationToken: "vt" });
    expect(await verify.backend.verifyOtp("wat_1", "otp-1", "bundle")).toEqual({
      type: "verified",
      verificationToken: "vt",
      walletSubOrganizationId: null,
    });
    const owned = backend(200, { verificationToken: "vt", walletSubOrganizationId: "sub-9" });
    expect(await owned.backend.verifyOtp("wat_1", "otp-1", "bundle")).toMatchObject({
      walletSubOrganizationId: "sub-9",
    });
    expect(verify.call().url).toMatch(/\/otp\/verify$/);
    expect(verify.call().headers["Content-Type"]).toBe("application/json");
    expect(verify.call().body).toEqual({ otpId: "otp-1", encryptedOtpBundle: "bundle" });

    const signup = backend(200, { subOrganizationId: "sub-1" });
    expect(await signup.backend.signup("wat_1", "vt", SIGNATURE)).toBe("sub-1");
    expect(signup.call().url).toMatch(/\/signup$/);
    expect(signup.call().body).toEqual({ verificationToken: "vt", clientSignature: SIGNATURE });

    const session = {
      provider: "rain",
      sessionToken: "jwt",
      expiresAt: "2026-10-20T15:00:00.000Z",
      providerUserId: "sub-1",
      walletAddress: "0xabc",
      solanaAddress: "So1",
    };
    const login = backend(200, session);
    expect(await login.backend.login("wat_1", "vt", SIGNATURE)).toEqual({
      sessionToken: "jwt",
      expiresAt: "2026-10-20T15:00:00.000Z",
      providerUserId: "sub-1",
      walletAddress: "0xabc",
      solanaAddress: "So1",
    });
    expect(login.call().body).toEqual({ verificationToken: "vt", clientSignature: SIGNATURE });
    const named = backend(200, session);
    await named.backend.login("wat_1", "vt", SIGNATURE, "sub-1");
    expect(named.call().body).toEqual({
      verificationToken: "vt",
      clientSignature: SIGNATURE,
      subOrganizationId: "sub-1",
    });

    const passkey = {
      challenge: "challenge",
      attestation: {
        credentialId: "cred",
        clientDataJson: "client",
        attestationObject: "object",
        transports: ["AUTHENTICATOR_TRANSPORT_INTERNAL"],
      },
      publicKey: `02${"ab".repeat(32)}`,
    };
    const passkeySignup = backend(200, { subOrganizationId: "sub-2" });
    expect(await passkeySignup.backend.signupPasskey("wat_2", passkey)).toBe("sub-2");
    expect(passkeySignup.call().url).toMatch(/\/signup\/passkey$/);
    expect(passkeySignup.call().body).toEqual(passkey);
  });

  it("reads a second-code answer from verifyOtp and verifies the second code with the signature", async () => {
    const first = backend(200, {
      secondCodeRequired: { contactType: "phone", maskedContact: "+1 ••• ••• 4567" },
      clientSignatureMessage: "login-message",
    });
    expect(await first.backend.verifyOtp("wat_1", "otp-1", "bundle")).toEqual({
      type: "secondCodeRequired",
      contact: { type: "phone", masked: "+1 ••• ••• 4567" },
      clientSignatureMessage: "login-message",
    });

    const second = backend(200, {
      provider: "rain",
      sessionToken: "jwt",
      expiresAt: "2026-10-20T15:00:00.000Z",
      providerUserId: "sub-1",
      walletAddress: "0xabc",
      solanaAddress: "So1",
    });
    expect(await second.backend.verifySecondOtp("wat_1", "otp-2", "bundle-2", SIGNATURE)).toMatchObject({
      sessionToken: "jwt",
      providerUserId: "sub-1",
    });
    expect(second.call().url).toMatch(/\/otp\/verify$/);
    expect(second.call().body).toEqual({
      otpId: "otp-2",
      encryptedOtpBundle: "bundle-2",
      clientSignature: SIGNATURE,
    });
  });

  it.each([
    [{ secondCodeRequired: { contactType: "fax", maskedContact: "x" }, clientSignatureMessage: "m" }],
    [{ secondCodeRequired: { contactType: "email" }, clientSignatureMessage: "m" }],
    [{ secondCodeRequired: { contactType: "email", maskedContact: "j•••@gmail.com" } }],
  ])("rejects a malformed second-code answer %j as RAIN_502", async (body) => {
    await expect(backend(200, body).backend.verifyOtp("wat_1", "otp-1", "bundle")).rejects.toMatchObject({
      code: "RAIN_502",
    });
  });
});

describe("rain-api auth errors", () => {
  it.each([
    [400, "Invalid or expired code", "invalidCode", "RAIN_203"],
    [400, "This contact can't receive a code", "verificationFailed", "RAIN_501"],
    [400, "This verification is for a different email or phone", "verificationFailed", "RAIN_501"],
    [401, "Token expired", "tokenRejected", "RAIN_202"],
    [401, "Invalid tenant", "forbidden", "RAIN_202"],
    [403, "This wallet auth token has no contact", "forbidden", "RAIN_202"],
    [404, "No wallet exists for this email or phone", "noWallet", "RAIN_501"],
    [409, "This wallet auth token has already been used", "conflict", "RAIN_501"],
    [429, "Too many attempts; try again shortly", "rateLimited", "RAIN_501"],
    [503, "Embedded wallets are not configured", "serverError", "RAIN_501"],
    [418, "teapot", "other", "RAIN_501"],
  ])("%i %s -> %s (%s)", async (status, message, kind, code) => {
    const t = backend(status, { statusCode: status, error: "Error", message });
    const error = await t.backend.initOtp("wat_1").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RainApiAuthError);
    expect(error).toMatchObject({ kind, statusCode: status, serverMessage: message });
    expect(RainError.from(error).code).toBe(code);
  });

  it("keeps a non-JSON error body as the message", async () => {
    const t = backend(502, "<html>Bad gateway</html>");
    await expect(t.backend.initOtp("wat_1")).rejects.toMatchObject({
      kind: "serverError",
      serverMessage: "<html>Bad gateway</html>",
    });
  });

  it("maps an unreachable server to a network error and an unreadable answer to an internal error", async () => {
    const offline = new RainApiAuthBackend({
      baseUrl: "https://api-dev.rain.xyz",
      fetchFn: (async () => {
        throw new TypeError("Failed to fetch");
      }) as unknown as typeof fetch,
    });
    await expect(offline.initOtp("wat_1")).rejects.toMatchObject({ code: "RAIN_301" });
    await expect(backend(200, "not json").backend.initOtp("wat_1")).rejects.toMatchObject({
      code: "RAIN_502",
    });
    await expect(backend(200, { otpId: "otp-1" }).backend.initOtp("wat_1")).rejects.toMatchObject({
      code: "RAIN_502",
    });
  });
});
