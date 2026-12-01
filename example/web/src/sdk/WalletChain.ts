import { type NetworkConfig, RainChain, type TokenInfo } from "@rainxyz/core";
import { SampleEnvironment } from "./SampleEnvironment";

export interface WalletChain {
  readonly key: string;
  readonly displayName: string;
  readonly chainId: number;
  readonly rpcUrl: string;
  readonly nativeSymbol: string;
  readonly isSolana: boolean;
  /** USDC on each chain, prefilled so a tester doesn't have to find a token first. */
  readonly defaultTokenAddress: string;
  /** Blank on Solana: an SPL transfer pays for the recipient's token account, so type it deliberately. */
  readonly defaultRecipient: string;
  readonly explorerName: string;
  readonly explorerBase: string;
}

const SAMPLE_RECIPIENT = "0x3cA8ac240F6ebeA8684b3E629A8e8C1f0E3bC0Ff";

const ALL: readonly WalletChain[] = [
  {
    key: "avalancheFuji",
    displayName: "EVM · Avalanche Fuji",
    chainId: RainChain.avalancheTestnet,
    rpcUrl: "https://api.avax-test.network/ext/bc/C/rpc",
    nativeSymbol: "AVAX",
    isSolana: false,
    defaultTokenAddress: "0x5425890298aed601595a70AB815c96711a31Bc65",
    defaultRecipient: SAMPLE_RECIPIENT,
    explorerName: "Snowtrace",
    explorerBase: "https://testnet.snowtrace.io",
  },
  {
    key: "baseSepolia",
    displayName: "EVM · Base Sepolia",
    chainId: RainChain.baseSepolia,
    rpcUrl: "https://base-sepolia-rpc.publicnode.com",
    nativeSymbol: "ETH",
    isSolana: false,
    defaultTokenAddress: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    defaultRecipient: SAMPLE_RECIPIENT,
    explorerName: "Basescan",
    explorerBase: "https://sepolia.basescan.org",
  },
  {
    key: "arbitrumSepolia",
    displayName: "EVM · Arbitrum Sepolia",
    chainId: RainChain.arbitrumSepolia,
    rpcUrl: "https://sepolia-rollup.arbitrum.io/rpc",
    nativeSymbol: "ETH",
    isSolana: false,
    defaultTokenAddress: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d",
    defaultRecipient: SAMPLE_RECIPIENT,
    explorerName: "Arbiscan",
    explorerBase: "https://sepolia.arbiscan.io",
  },
  {
    key: "ethereumSepolia",
    displayName: "EVM · Ethereum Sepolia",
    chainId: 11155111,
    rpcUrl: "https://ethereum-sepolia-rpc.publicnode.com",
    nativeSymbol: "ETH",
    isSolana: false,
    defaultTokenAddress: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
    defaultRecipient: SAMPLE_RECIPIENT,
    explorerName: "Etherscan",
    explorerBase: "https://sepolia.etherscan.io",
  },
  {
    key: "baseMainnet",
    displayName: "EVM · Base",
    chainId: RainChain.baseMainnet,
    rpcUrl: "https://mainnet.base.org",
    nativeSymbol: "ETH",
    isSolana: false,
    defaultTokenAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    defaultRecipient: SAMPLE_RECIPIENT,
    explorerName: "Basescan",
    explorerBase: "https://basescan.org",
  },
  {
    key: "arbitrumMainnet",
    displayName: "EVM · Arbitrum",
    chainId: RainChain.arbitrumMainnet,
    rpcUrl: "https://arb1.arbitrum.io/rpc",
    nativeSymbol: "ETH",
    isSolana: false,
    defaultTokenAddress: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
    defaultRecipient: SAMPLE_RECIPIENT,
    explorerName: "Arbiscan",
    explorerBase: "https://arbiscan.io",
  },
  {
    key: "solanaDevnet",
    displayName: "Solana · Devnet",
    chainId: RainChain.solanaDevnet,
    rpcUrl: "https://api.devnet.solana.com",
    nativeSymbol: "SOL",
    isSolana: true,
    defaultTokenAddress: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
    defaultRecipient: "",
    explorerName: "Solana Explorer",
    explorerBase: "https://explorer.solana.com",
  },
];

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export const WalletChains = {
  /** Every chain, for lookups: a collateral contract on a hidden chain still resolves a name. */
  all: ALL,
  /**
   * The chains this build offers: every chain minus the other environment's Auth Pull chains, where
   * an approval would be rejected and a mainnet send would move real funds.
   */
  selectable: ALL.filter((chain) => !SampleEnvironment.foreignAuthPullChains.has(chain.chainId)),

  from(chainId: number): WalletChain | undefined {
    return ALL.find((chain) => chain.chainId === chainId);
  },

  networkConfigs(options: { evmOnly?: boolean } = {}): NetworkConfig[] {
    return WalletChains.selectable
      .filter((chain) => !(options.evmOnly && chain.isSolana))
      .map((chain) => ({ chainId: chain.chainId, rpcUrl: chain.rpcUrl, networkName: chain.displayName }));
  },

  /**
   * The tokens the demo names: an SPL mint has no on-chain symbol, and the SDK's built-in registry
   * is mainnet-only.
   */
  demoTokens(): TokenInfo[] {
    return WalletChains.selectable.map((chain) => ({
      chainId: chain.chainId,
      address: chain.defaultTokenAddress,
      symbol: "USDC",
      decimals: 6,
      name: chain.isSolana ? "USD Coin (devnet)" : "USDC",
    }));
  },

  /** The picker's answer before any SDK exists; once one does, `rain.authPullChainIds` is stricter. */
  supportsAuthPull(chain: WalletChain): boolean {
    return SampleEnvironment.authPullChains.has(chain.chainId);
  },

  /**
   * Whether a Rain collateral contract on `contractChainId` belongs to a wallet on `chain`. Solana
   * matches the exact cluster; any EVM contract can serve an EVM wallet, but a user can hold
   * contracts on several EVM chains, so prefer an exact chain match before falling back to this.
   */
  ownsCollateralContract(chain: WalletChain, contractChainId: number): boolean {
    return chain.isSolana ? contractChainId === chain.chainId : !RainChain.isSolana(contractChainId);
  },

  /** A light client-side check; the SDK validates authoritatively. */
  isValidAddress(chain: WalletChain, address: string): boolean {
    return chain.isSolana ? BASE58.test(address) : EVM_ADDRESS.test(address);
  },

  txUrl(chain: WalletChain, hash: string): string {
    return `${chain.explorerBase}/tx/${hash}${chain.isSolana ? "?cluster=devnet" : ""}`;
  },

  addressUrl(chain: WalletChain, address: string): string {
    return `${chain.explorerBase}/address/${address}${chain.isSolana ? "?cluster=devnet" : ""}`;
  },
};
