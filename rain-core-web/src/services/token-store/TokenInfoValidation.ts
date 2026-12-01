import { SolanaChains } from "../../constants/SolanaChains";
import { RainError } from "../../core/RainError";
import type { TokenInfo } from "../../models/TokenInfo";
import { MAX_DECIMALS } from "../../utils/amounts";
import { decodeBase58 } from "../../utils/base58";
import { validateAndChecksum } from "../../utils/hex";

/**
 * Validates host-supplied token metadata before it can scale an amount: an EVM address must be
 * `0x` + 40 hex (EIP-55 when mixed-case), a Solana mint base58 of 32 bytes, decimals 0...77.
 */
export const TokenInfoValidation = {
  /** Checks the whole list first, so a bad entry stores nothing. */
  requireValid(tokens: readonly TokenInfo[]): void {
    for (const token of tokens) TokenInfoValidation.requireValidToken(token);
  },

  requireValidToken(token: TokenInfo): void {
    const where = `token ${token.address} on chain ${token.chainId}`;
    if (!Number.isInteger(token.chainId) || token.chainId <= 0) {
      throw new RainError.InvalidConfig(`Invalid chainId for ${where}`);
    }
    if (!Number.isInteger(token.decimals) || token.decimals < 0 || token.decimals > MAX_DECIMALS) {
      throw new RainError.InvalidConfig(
        `decimals must be 0...${MAX_DECIMALS} for ${where}, got ${token.decimals}`,
      );
    }
    if (!TokenInfoValidation.isValidAddress(token.chainId, token.address)) {
      throw new RainError.InvalidConfig(`Malformed address for ${where}`);
    }
  },

  isValidAddress(chainId: number, address: string): boolean {
    if (SolanaChains.isSolana(chainId)) {
      try {
        return decodeBase58(address).length === 32;
      } catch {
        return false;
      }
    }
    if (!address.startsWith("0x")) return false;
    try {
      validateAndChecksum(address, "address");
      return true;
    } catch {
      return false;
    }
  },

  /** A chain-read decimals outside 0...77 cannot scale an amount; refused, never defaulted. */
  requireValidChainDecimals(decimals: number, chainId: number, address: string): void {
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > MAX_DECIMALS) {
      throw new RainError.InvalidConfig(
        `decimals() of ${address} on chain ${chainId} returned ${decimals}, outside 0...${MAX_DECIMALS}`,
      );
    }
  },
};
