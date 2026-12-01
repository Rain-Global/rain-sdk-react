// `@portal-hq/web` publishes raw `.ts` sources as its types; this module stands in for them.
import type { PortalClient, PortalClientOptions } from "../PortalClient";

declare class Portal implements PortalClient {
  constructor(options: PortalClientOptions);
  onReady(callback: () => unknown): () => void;
  request: PortalClient["request"];
  getEip155Address: PortalClient["getEip155Address"];
  getAssets: PortalClient["getAssets"];
  getTransactions: PortalClient["getTransactions"];
}

export default Portal;
