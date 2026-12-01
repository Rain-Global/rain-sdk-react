import { RainAuthPullChains, RainAuthPullConfig } from "@rainxyz/core";
import { RainWalletEnvironment } from "@rainxyz/wallet";

/**
 * The Rain environment this demo talks to. One constant drives the Rain API host, the Rain wallet's
 * environment, the chains the picker offers and the Auth Pull tokens, which have to agree.
 * Sandbox only: the production Rain API rejects browser calls from localhost.
 */
export const SampleEnvironment = {
  displayName: "Sandbox",
  rainApiBaseUrl: "https://api-dev.rain.xyz",
  rainWalletEnvironment: RainWalletEnvironment.sandbox,
  authPullChains: new Set(RainAuthPullChains.sandbox),
  foreignAuthPullChains: new Set(RainAuthPullChains.production),
  productionDisabledReason:
    "Production is disabled: the production Rain API rejects browser calls from localhost. Call it from your backend.",
  authPullConfig(): RainAuthPullConfig {
    return RainAuthPullConfig.sandbox();
  },
} as const;
