import { type ManagedTurnkeyConfig, ManagedTurnkeyProvider } from "@rainxyz/turnkey/internal";

type BackingFactory = (config: ManagedTurnkeyConfig) => ManagedTurnkeyProvider;

const defaultFactory: BackingFactory = (config) => new ManagedTurnkeyProvider(config);
let factory = defaultFactory;

export function createBacking(config: ManagedTurnkeyConfig): ManagedTurnkeyProvider {
  return factory(config);
}

/** Replaces how the backing provider is built; `undefined` restores the default. For tests only. */
export function setRainWalletBackingForTests(replacement: BackingFactory | undefined): void {
  factory = replacement ?? defaultFactory;
}
