// @vitest-environment happy-dom
import { type ProviderDescriptor, RainSdk, type WalletProvider } from "@rainxyz/core";
import { StateStream } from "@rainxyz/core/adapter";
import type { RainProvider, RainWalletAuthState, RainWalletSessionState } from "@rainxyz/wallet";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  type RainClientState,
  RainSdkProvider,
  type RainWalletAuth,
  useAuthPullChains,
  useRainClient,
  useRainSdk,
  useRainWalletAuth,
  useSessionState,
} from "../src/index";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const EVM = "0x1111111111111111111111111111111111111111";

function descriptor(id = "custom-wallet"): ProviderDescriptor {
  return {
    id,
    capabilities: new Set(),
    create: async () => ({ id, getWalletAddress: async () => EVM }) as unknown as WalletProvider,
  };
}

async function sdk(...descriptors: ProviderDescriptor[]) {
  let builder = RainSdk.builder().rpcEndpoints({ 84532: "https://base-sepolia.test" });
  for (const d of descriptors) builder = builder.register(d);
  return builder.build();
}

class FakeWallet {
  readonly authStream = new StateStream<"loading" | "authenticated" | "unauthenticated">("loading");
  readonly sessionStream = new StateStream<{ status: string }>({ status: "loading" });
  readonly calls: string[] = [];

  get authState() {
    return this.authStream;
  }

  currentAuthState() {
    return this.authStream.value;
  }

  get sessionState() {
    return this.sessionStream;
  }

  currentSessionState() {
    return this.sessionStream.value;
  }

  async sendLoginCode(contact: { email: string }) {
    this.calls.push(`send:${contact.email}`);
  }

  async confirmLoginCode(code: string) {
    this.calls.push(`confirm:${code}`);
  }

  async sendSecondLoginCode() {
    this.calls.push("sendSecond");
  }

  async confirmSecondLoginCode(code: string) {
    this.calls.push(`confirmSecond:${code}`);
    this.authStream.set("authenticated");
  }

  async logout() {
    this.authStream.set("unauthenticated");
  }
}

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

function render(node: ReactNode) {
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(node));
  cleanup = () => act(() => root.unmount());
  return container;
}

describe("RainSdkProvider", () => {
  it("throws InvalidConfig when a hook runs outside the provider", () => {
    const Probe = () => {
      useRainSdk();
      return null;
    };
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => render(<Probe />)).toThrow("useRainSdk must be called inside <RainSdkProvider>");
    error.mockRestore();
  });

  it("exposes the SDK and its Auth Pull chains", async () => {
    const rain = await sdk();
    const seen: unknown[] = [];
    const Probe = () => {
      seen.push(useRainSdk(), useAuthPullChains());
      return null;
    };
    render(
      <RainSdkProvider sdk={rain}>
        <Probe />
      </RainSdkProvider>,
    );
    expect(seen).toEqual([rain, rain.authPullChainIds]);
  });
});

describe("useRainClient", () => {
  it("is loading, then ready with the provider's client", async () => {
    const rain = await sdk(descriptor());
    const states: RainClientState[] = [];
    const Probe = () => {
      states.push(useRainClient("custom-wallet"));
      return null;
    };
    render(
      <RainSdkProvider sdk={rain}>
        <Probe />
      </RainSdkProvider>,
    );
    await act(async () => {
      await rain.provider("custom-wallet");
    });
    expect(states[0]?.status).toBe("loading");
    const last = states.at(-1);
    expect(last?.status).toBe("ready");
    await expect(last?.client?.getWalletAddress()).resolves.toBe(EVM);
  });

  it("reports an unregistered provider as an error state", async () => {
    const rain = await sdk();
    let state: RainClientState | undefined;
    const Probe = () => {
      state = useRainClient("missing");
      return null;
    };
    render(
      <RainSdkProvider sdk={rain}>
        <Probe />
      </RainSdkProvider>,
    );
    await act(async () => {
      await rain.provider("missing").catch(() => undefined);
    });
    expect(state?.status).toBe("error");
    expect(state?.error?.kind).toBe("providerNotRegistered");
  });

  it("renders loading during SSR", async () => {
    const rain = await sdk(descriptor());
    const Probe = () => <span>{useRainClient("custom-wallet").status}</span>;
    expect(
      renderToString(
        <RainSdkProvider sdk={rain}>
          <Probe />
        </RainSdkProvider>,
      ),
    ).toBe("<span>loading</span>");
  });
});

describe("state hooks", () => {
  it("re-renders on session changes and reads the current state during SSR", () => {
    const wallet = new FakeWallet();
    const Probe = () => <span>{useSessionState(wallet).status}</span>;
    expect(renderToString(<Probe />)).toBe("<span>loading</span>");

    const container = render(<Probe />);
    expect(container.textContent).toBe("loading");
    act(() => wallet.sessionStream.set({ status: "active" }));
    expect(container.textContent).toBe("active");
  });

  it("returns auth state with the login actions bound to the provider", async () => {
    const wallet = new FakeWallet();
    let auth: ReturnType<typeof useRainWalletAuth<FakeWallet>> | undefined;
    const Probe = () => {
      auth = useRainWalletAuth(wallet);
      return <span>{auth.state}</span>;
    };
    const container = render(<Probe />);
    expect(container.textContent).toBe("loading");
    expect(Object.keys(auth ?? {}).sort()).toEqual([
      "confirmLoginCode",
      "confirmSecondLoginCode",
      "logout",
      "sendLoginCode",
      "sendSecondLoginCode",
      "state",
    ]);

    const { sendLoginCode, confirmLoginCode, sendSecondLoginCode, confirmSecondLoginCode } = auth ?? {};
    await act(async () => {
      await sendLoginCode?.({ email: "a@b.co" });
      await confirmLoginCode?.("123456");
      await sendSecondLoginCode?.();
      await confirmSecondLoginCode?.("654321");
    });
    expect(wallet.calls).toEqual(["send:a@b.co", "confirm:123456", "sendSecond", "confirmSecond:654321"]);
    expect(container.textContent).toBe("authenticated");
  });

  it("types the Rain wallet's state and actions", () => {
    expectTypeOf<RainWalletAuth<RainProvider>["state"]>().toEqualTypeOf<RainWalletAuthState>();
    expectTypeOf<RainWalletAuth<RainProvider>["loginWithPasskey"]>().toEqualTypeOf<
      RainProvider["loginWithPasskey"]
    >();
    expectTypeOf<RainWalletAuth<RainProvider>["confirmSecondLoginCode"]>().toEqualTypeOf<
      RainProvider["confirmSecondLoginCode"]
    >();
    const readSession = (provider: RainProvider) => useSessionState(provider);
    expectTypeOf(readSession).returns.toEqualTypeOf<RainWalletSessionState>();
  });
});
