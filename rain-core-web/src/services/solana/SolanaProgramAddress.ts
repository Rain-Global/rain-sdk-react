import { address, getAddressEncoder, getProgramDerivedAddress } from "@solana/kit";
import { RainError } from "../../core/RainError";
import { SolanaPrograms } from "./SolanaTransactionBuilder";

const encoder = getAddressEncoder();

function key(value: string, label: string) {
  try {
    return address(value);
  } catch {
    throw new RainError.InternalError(`Invalid Solana ${label} address: ${value}`);
  }
}

/** Program-derived addresses, on `@solana/kit` (bump search with the ed25519 off-curve check). */
export const SolanaProgramAddress = {
  /** The token program is a seed: a Token-2022 mint derives a different account than classic SPL. */
  async associatedTokenAddress(owner: string, mint: string, tokenProgramId: string): Promise<string> {
    const [pda] = await getProgramDerivedAddress({
      programAddress: key(SolanaPrograms.associatedTokenAccount, "ATA program"),
      seeds: [
        encoder.encode(key(owner, "owner")),
        encoder.encode(key(tokenProgramId, "token program")),
        encoder.encode(key(mint, "mint")),
      ],
    });
    return pda;
  },

  async findProgramAddress(seeds: Uint8Array[], programId: string): Promise<string> {
    const [pda] = await getProgramDerivedAddress({ programAddress: key(programId, "program"), seeds });
    return pda;
  },
};
