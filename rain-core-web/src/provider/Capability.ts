/**
 * Optional behaviours a wallet provider may support, so core degrades gracefully instead of failing.
 *
 * - `export` — key material can be exported.
 * - `recovery` — the wallet supports a recovery ceremony.
 * - `multiChain` — accounts across chain families (EVM + Solana).
 * - `biometricGate` — signing is gated behind a biometric or passkey prompt.
 * - `gasSponsorship` — sends are fee-sponsored; core's per-chain check is
 *   `WalletProvider.sponsorsFees(chainId)`, which defaults to this capability.
 */
export const Capability = {
  export: "export",
  recovery: "recovery",
  multiChain: "multiChain",
  biometricGate: "biometricGate",
  gasSponsorship: "gasSponsorship",
} as const;
export type Capability = (typeof Capability)[keyof typeof Capability];
