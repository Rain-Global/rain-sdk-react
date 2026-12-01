/**
 * Stable identifier for a wallet provider. A string, not a closed union, so hosts can register their
 * own provider under a custom id.
 */
export type ProviderId = "portal" | "turnkey" | "privy" | "rain" | (string & {});

export const ProviderId = {
  portal: "portal",
  turnkey: "turnkey",
  privy: "privy",
  /** The Rain wallet, shipped in `@rainxyz/wallet`. */
  rain: "rain",
} as const;
