/** The `@portal-hq/web` constructor options Rain sets. */
export interface PortalClientOptions {
  /** CAIP-2 chain id (`eip155:<id>`) to RPC URL. */
  rpcConfig: Record<string, string>;
  /** The Client Session Token. */
  authToken: string;
  autoApprove: boolean;
  chainId?: number | undefined;
  host?: string | undefined;
}

export interface PortalRequest {
  /** CAIP-2, e.g. `eip155:8453`. */
  chainId: string;
  method: string;
  params?: unknown;
}

export interface PortalAssetBalance {
  balance: string;
  decimals: number;
  name: string;
  rawBalance: string;
  symbol: string;
  metadata?: Record<string, unknown>;
}

export interface PortalAssets {
  nativeBalance?: PortalAssetBalance;
  tokenBalances?: PortalAssetBalance[];
}

export interface PortalTransaction {
  asset?: string | null;
  blockNum?: string;
  category?: string;
  chainId: number;
  from: string;
  hash: string;
  metadata?: { blockTimestamp?: string };
  rawContract?: { address?: string | null; decimal?: string | null; value?: string | null } | null;
  to?: string | null;
  uniqueId?: string;
  value?: number | null;
}

/**
 * The slice of `@portal-hq/web`'s `Portal` that Rain calls. The instance handed to
 * `onPortalCreated` is the full `Portal`; cast it to reach backup, recovery or eject.
 */
export interface PortalClient {
  onReady(callback: () => unknown): () => void;
  request(request: PortalRequest): Promise<unknown>;
  /** `""` when the client has no EVM wallet yet. */
  getEip155Address(): Promise<string>;
  getAssets(chainId: string): Promise<PortalAssets>;
  getTransactions(
    chainId: string,
    limit?: number,
    offset?: number,
    order?: "asc" | "desc",
  ): Promise<PortalTransaction[]>;
}

/** Builds a `Portal` and resolves once its MPC frame reports ready. */
export async function createPortalClient(options: PortalClientOptions): Promise<PortalClient> {
  const { default: Portal } = await import("@portal-hq/web");
  const portal = new Portal(options);
  await new Promise<void>((resolve) => {
    portal.onReady(() => resolve());
  });
  return portal;
}
