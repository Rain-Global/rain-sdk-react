export interface Eip1193Provider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

/** The slice of a Privy `ConnectedWallet` (from `useWallets()`) that Rain calls. */
export interface PrivyEthereumWallet {
  address: string;
  switchChain(chainId: number): Promise<void>;
  getEthereumProvider(): Promise<Eip1193Provider>;
}

/** The slice of a Privy `ConnectedStandardSolanaWallet` (from `@privy-io/react-auth/solana`) that Rain calls. */
export interface PrivySolanaWallet {
  address: string;
  signTransaction(input: {
    transaction: Uint8Array;
    chain?: string;
  }): Promise<{ signedTransaction: Uint8Array }>;
}
