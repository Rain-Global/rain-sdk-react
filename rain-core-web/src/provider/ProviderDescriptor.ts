import type { Capability } from "./Capability";
import type { ProviderContext } from "./ProviderContext";
import type { ProviderId } from "./ProviderId";
import type { WalletProvider } from "./WalletProvider";

/**
 * A registrable wallet provider — the adapter side of the split. It advertises `id` and
 * `capabilities` up front and defers vendor wiring to `create`, which core calls lazily on first use.
 *
 * @experimental Rain may add members in any release.
 */
export interface ProviderDescriptor {
  readonly id: ProviderId;
  readonly capabilities: ReadonlySet<Capability>;

  /** Materializes the vendor-backed wallet with core's shared, vendor-free infrastructure. */
  create(context: ProviderContext): Promise<WalletProvider>;

  /**
   * Releases everything the descriptor owns outside the wallet (vendor clients, session watchers,
   * listeners). Called by `RainSdk.close()`; idempotent and terminal. Optional.
   */
  close?(): void;
}
