/**
 * A token to read a balance for: the chain's native currency, or a contract (ERC-20 address, or the
 * SPL mint on Solana). Contract equality is case-insensitive.
 */
export type Token = { readonly type: "native" } | { readonly type: "contract"; readonly address: string };

export const Token = {
  native: { type: "native" } as Token,

  contract(address: string): Token {
    return { type: "contract", address };
  },

  /** The contract address lowercased for lookup, or `undefined` for native. */
  normalizedAddress(token: Token): string | undefined {
    return token.type === "contract" ? token.address.toLowerCase() : undefined;
  },

  equals(a: Token, b: Token): boolean {
    return Token.normalizedAddress(a) === Token.normalizedAddress(b) && a.type === b.type;
  },
} as const;
