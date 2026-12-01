import { Capability, ProviderId, RainSdk, TurnkeyProvider } from "@rainxyz/turnkey";
import { type ManagedTurnkeyConfig, ManagedTurnkeyProvider } from "@rainxyz/turnkey/internal";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RainProvider, type RainWalletConfig, RainWalletEnvironment } from "../src";
import { setRainWalletBackingForTests } from "../src/backing";

const authTokenProvider = async () => "wat_1";
const HOST: RainWalletConfig = { environment: RainWalletEnvironment.sandbox, authTokenProvider };

function stubbedBacking() {
  const configs: ManagedTurnkeyConfig[] = [];
  let backing: ManagedTurnkeyProvider | undefined;
  setRainWalletBackingForTests((config) => {
    configs.push(config);
    backing = new ManagedTurnkeyProvider(config, {
      createClient: async () => {
        throw new Error("no vendor client in this test");
      },
    });
    for (const name of [
      "sendLoginCode",
      "confirmLoginCode",
      "sendSecondLoginCode",
      "confirmSecondLoginCode",
      "loginWithPasskey",
      "signUpWithPasskey",
      "addPasskey",
      "sendContactVerificationCode",
      "confirmContactVerification",
      "logout",
      "refreshSession",
      "exportRecoveryPhraseValue",
      "exportPrivateKeyValue",
    ] as const) {
      vi.spyOn(backing, name).mockResolvedValue(undefined as never);
    }
    return backing;
  });
  return { configs, backing: () => backing! };
}

afterEach(() => setRainWalletBackingForTests(undefined));

describe("RainProvider", () => {
  it("embeds Rain's backend identity; the host passes the environment, its tokens and behavior", () => {
    const { configs } = stubbedBacking();
    const onSessionExpired = () => {};
    const wallet = new RainProvider({
      ...HOST,
      passkeyDomain: "example.com",
      sponsorGas: false,
      onSessionExpired,
    });
    expect(wallet.id).toBe(ProviderId.rain);
    expect(configs[0]).toEqual({
      organizationId: "63495e45-8e64-42b5-b602-c68f019ca806",
      rainApiBaseUrl: "https://api-dev.rain.xyz",
      authTokenProvider,
      passkeyDomain: "example.com",
      sponsorGas: false,
      sessionPolicy: undefined,
      onSessionExpired,
    });
    expect([...wallet.capabilities]).toEqual([Capability.export, Capability.multiChain]);
    expect([...new RainProvider(HOST).capabilities]).toEqual([
      Capability.export,
      Capability.multiChain,
      Capability.gasSponsorship,
    ]);
  });

  it("maps each environment to its own organization and Rain API, production by default", () => {
    const { configs } = stubbedBacking();
    new RainProvider({ ...HOST, environment: RainWalletEnvironment.sandbox });
    new RainProvider({ ...HOST, environment: RainWalletEnvironment.production });
    new RainProvider({ authTokenProvider });
    expect(configs.map((c) => [c.organizationId, c.rainApiBaseUrl])).toEqual([
      ["63495e45-8e64-42b5-b602-c68f019ca806", "https://api-dev.rain.xyz"],
      ["306c2e82-5ae2-4be6-8b41-1ab0cc6b0ab5", "https://api.rain.xyz"],
      ["306c2e82-5ae2-4be6-8b41-1ab0cc6b0ab5", "https://api.rain.xyz"],
    ]);
  });

  it("rejects an environment that is not sandbox or production", () => {
    stubbedBacking();
    for (const environment of [{ type: "custom", baseUrl: "https://api.example.com" }, { type: "staging" }]) {
      expect(() => new RainProvider({ ...HOST, environment: environment as never })).toThrow(
        expect.objectContaining({ code: "RAIN_102" }),
      );
    }
    expect(() => new (RainProvider as new () => RainProvider)()).toThrow(
      expect.objectContaining({ code: "RAIN_102" }),
    );
  });

  it("forwards every member to the managed Turnkey provider", async () => {
    const { backing } = stubbedBacking();
    const wallet = new RainProvider(HOST);
    await wallet.sendLoginCode({ email: "a@b.co" });
    await wallet.confirmLoginCode("123456");
    await wallet.sendSecondLoginCode();
    await wallet.confirmSecondLoginCode("654321");
    await wallet.loginWithPasskey();
    await wallet.signUpWithPasskey();
    await wallet.addPasskey();
    await wallet.sendContactVerificationCode({ phone: "+15551234567" });
    await wallet.confirmContactVerification("123456");
    await wallet.exportPrivateKeyValue("solana");
    await wallet.refreshSession();
    await wallet.logout();
    const b = backing();
    expect(b.sendLoginCode).toHaveBeenCalledWith({ email: "a@b.co" });
    expect(b.confirmLoginCode).toHaveBeenCalledWith("123456");
    expect(b.confirmSecondLoginCode).toHaveBeenCalledWith("654321");
    expect(b.sendContactVerificationCode).toHaveBeenCalledWith({ phone: "+15551234567" });
    expect(b.exportPrivateKeyValue).toHaveBeenCalledWith("solana");
    for (const name of [
      "sendSecondLoginCode",
      "loginWithPasskey",
      "signUpWithPasskey",
      "addPasskey",
      "logout",
      "refreshSession",
    ] as const) {
      expect(b[name]).toHaveBeenCalledOnce();
    }
  });

  it("validates the session policy at construction", () => {
    expect(() => new RainProvider({ ...HOST, sessionPolicy: { refreshExpirationSeconds: 0 } })).toThrow(
      expect.objectContaining({ code: "RAIN_102" }),
    );
  });

  it("cannot be registered alongside the Turnkey provider", async () => {
    stubbedBacking();
    const builder = RainSdk.builder()
      .register(new RainProvider(HOST))
      .register(new TurnkeyProvider({ client: {} as never }));
    await expect(builder.build()).rejects.toMatchObject({ code: "RAIN_102" });
  });

  it("close is terminal: auth and export throw RAIN_102 and the auth state reads unauthenticated", async () => {
    const { backing } = stubbedBacking();
    const wallet = new RainProvider(HOST);
    wallet.close();
    wallet.close();
    expect(wallet.currentAuthState()).toBe("unauthenticated");
    expect(wallet.hasActiveSession()).toBe(false);
    await expect(wallet.sendLoginCode({ email: "a@b.co" })).rejects.toMatchObject({ code: "RAIN_102" });
    await expect(wallet.exportRecoveryPhraseValue()).rejects.toMatchObject({ code: "RAIN_102" });
    expect(backing().sendLoginCode).not.toHaveBeenCalled();
  });
});
