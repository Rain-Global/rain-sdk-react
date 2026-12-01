import { RainError } from "../core/RainError";
import { RainChain } from "../models/RainChain";

/** @internal */
export type RainAuthPullKind = "sandbox" | "production" | "custom";

const KIND = Symbol("kind");

/**
 * Trusted Auth Pull targets: per chain, the token contract approvals may name. Approvals are
 * disabled until a host supplies one; every approval, allowance read, confirmation and fee estimate
 * must then use the configured token for the chain. The spender is not configured: it is the user's
 * collateral contract, passed on each call.
 */
export class RainAuthPullConfig {
  readonly tokenAddresses: Readonly<Record<number, string>>;
  readonly [KIND]: RainAuthPullKind;

  private constructor(tokenAddresses: Record<number, string>, kind: RainAuthPullKind) {
    this.tokenAddresses = Object.freeze({ ...tokenAddresses });
    this[KIND] = kind;
  }

  /** Canonical sandbox USDC contracts (Base Sepolia, Arbitrum Sepolia). */
  static sandbox(): RainAuthPullConfig {
    return new RainAuthPullConfig(
      {
        [RainChain.baseSepolia]: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
        [RainChain.arbitrumSepolia]: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d",
      },
      "sandbox",
    );
  }

  /** Canonical production USDC contracts (Base, Arbitrum). */
  static production(): RainAuthPullConfig {
    return new RainAuthPullConfig(
      {
        [RainChain.baseMainnet]: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        [RainChain.arbitrumMainnet]: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
      },
      "production",
    );
  }

  /**
   * Explicit targets for a non-standard Rain deployment. Its chains may come from either
   * environment's set; the token map must be exact.
   */
  static custom(tokenAddresses: Record<number, string>): RainAuthPullConfig {
    if (typeof tokenAddresses !== "object" || tokenAddresses === null) {
      throw new RainError.InvalidConfig(
        "RainAuthPullConfig.custom takes the token contract per chain and no operator address",
      );
    }
    return new RainAuthPullConfig(tokenAddresses, "custom");
  }
}

/** @internal */
export function authPullKind(config: RainAuthPullConfig): RainAuthPullKind {
  return config[KIND];
}

/**
 * The chains Rain's Auth Pull runs on, per environment. Gate UI on `rain.authPullChainIds` (the
 * config intersected with configured RPC endpoints); use these only before an SDK exists.
 */
export const RainAuthPullChains = {
  sandbox: Object.freeze([RainChain.baseSepolia, RainChain.arbitrumSepolia]) as readonly number[],
  production: Object.freeze([RainChain.baseMainnet, RainChain.arbitrumMainnet]) as readonly number[],
};

/** @internal The chains a config of `kind` may name; custom may draw on either environment. */
export function supportedAuthPullChains(kind: RainAuthPullKind): ReadonlySet<number> {
  switch (kind) {
    case "sandbox":
      return new Set(RainAuthPullChains.sandbox);
    case "production":
      return new Set(RainAuthPullChains.production);
    case "custom":
      return new Set([...RainAuthPullChains.sandbox, ...RainAuthPullChains.production]);
  }
}
