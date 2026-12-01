import { RainError } from "@rainxyz/core";
import { SOLANA_DEVNET, SOLANA_MAINNET, SolanaChains } from "@rainxyz/core/adapter";

const EVM_SEND_CHAIN_IDS: ReadonlySet<number> = new Set([
  1, // Ethereum
  11155111, // Ethereum Sepolia
  10, // Optimism
  11155420, // Optimism Sepolia
  56, // BNB Smart Chain
  97, // BNB testnet
  137, // Polygon
  80002, // Polygon Amoy
  143, // Monad
  10143, // Monad testnet
  4217, // Tempo
  42431, // Tempo Moderato
  4663, // Robinhood Chain
  46630, // Robinhood Chain testnet
  8453, // Base
  84532, // Base Sepolia
  42161, // Arbitrum One
  421614, // Arbitrum Sepolia
]);

const SOLANA_SEND_CHAIN_IDS: ReadonlySet<number> = new Set([SOLANA_MAINNET, SOLANA_DEVNET]);

/**
 * The networks Turnkey broadcasts on (docs.turnkey.com, transaction management, broadcasting).
 * Sends anywhere else fail closed with `ChainNotSupported` (RAIN_104) before any work starts; reads
 * and estimates are never gated.
 */
export const TurnkeyBroadcastChains = {
  /** EVM chains Turnkey's balances API covers; every Solana cluster is tried as well. */
  balanceApiChainIds: new Set([1, 11155111, 8453, 84532, 137, 80002]) as ReadonlySet<number>,

  supportsSend(chainId: number): boolean {
    return SolanaChains.isSolana(chainId)
      ? SOLANA_SEND_CHAIN_IDS.has(chainId)
      : EVM_SEND_CHAIN_IDS.has(chainId);
  },

  requireSendSupport(chainId: number): void {
    if (TurnkeyBroadcastChains.supportsSend(chainId)) return;
    throw new RainError.ChainNotSupported(
      chainId,
      "Turnkey-managed broadcast does not cover this chain; this wallet can read balances and history " +
        "on it, but cannot send. See docs.turnkey.com/features/transaction-management/broadcasting.",
    );
  },
} as const;
