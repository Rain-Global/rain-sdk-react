import type { NativeCurrency } from "../models/NativeCurrency";
import type { TokenInfo } from "../models/TokenInfo";
import { SOLANA_DEVNET, SOLANA_MAINNET, SOLANA_TESTNET, SolanaChains } from "./SolanaChains";

type Row = [address: string, symbol: string, decimals: number, name: string];

const rows: Record<number, Row[]> = {
  1: [
    ["0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", "USDC", 6, "USDC"],
    ["0x6c3ea9036406852006290770BEdFcAbA0e23A0e8", "PYUSD", 6, "PayPal USD"],
    ["0xdAC17F958D2ee523a2206206994597C13D831ec7", "USDT", 6, "Tether USD"],
    ["0xfdcC3dd6671eaB0709A4C0f3F53De9a333d80798", "SBC", 18, "SBC"],
    ["0x4F604735c1cF31399C6E711D5962b2B3E0225AD3", "USDGLO", 18, "Glo Dollar"],
    ["0xC9E3df3D230980B45adC623C81C3DF4A73a5350f", "USD+", 6, "USD+"],
    ["0xe343167631d89B6Ffc58B88d6b7fB0228795491D", "USDG", 6, "Global Dollar"],
  ],
  10: [
    ["0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", "USDC", 6, "USDC"],
    ["0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1", "DAI", 18, "Dai Stablecoin"],
    ["0x94b008aA00579c1307B0EF2c499aD98a8ce58e58", "USDT", 6, "Tether USD"],
    ["0xf9FB20B8E097904f0aB7d12e9DbeE88f2dcd0F16", "SBC", 18, "SBC"],
    ["0x4F604735c1cF31399C6E711D5962b2B3E0225AD3", "USDGLO", 18, "Glo Dollar"],
  ],
  56: [
    ["0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", "USDC", 18, "USDC"],
    ["0x55d398326f99059fF775485246999027B3197955", "USDT", 18, "Tether USD"],
  ],
  137: [
    ["0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", "USDC", 6, "USDC"],
    ["0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174", "USDC.e", 6, "Bridged USDC"],
    ["0xc2132D05D31c914a87C6611C10748AEb04B58e8F", "USDT", 6, "Tether USD"],
    ["0xfdcC3dd6671eaB0709A4C0f3F53De9a333d80798", "SBC", 18, "SBC"],
    ["0x4F604735c1cF31399C6E711D5962b2B3E0225AD3", "USDGLO", 18, "Glo Dollar"],
    ["0x949E7b96C3946A0A035d33094FcB58418d50c505", "rUSD", 18, "Rain USD"],
  ],
  143: [["0x754704Bc059F8C67012fEd69BC8A327a5aafb603", "USDC", 6, "USDC"]],
  324: [["0x1d17CBcF0D6D143135aE902365D2E5e2A16538D4", "USDC", 6, "USDC"]],
  8453: [
    ["0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "USDC", 6, "USDC"],
    ["0xFa2ACD0861Bd3219D5764d349D3a970AE8321620", "DKUSD", 6, "DKUSD"],
    ["0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb", "DAI", 18, "Dai Stablecoin"],
    ["0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", "USDT", 6, "Tether USD"],
    ["0xfdcC3dd6671eaB0709A4C0f3F53De9a333d80798", "SBC", 18, "SBC"],
    ["0xd899C2254C1F4B11FfF038571D6cb02aB8860eC8", "rUSD", 6, "Rain USD"],
    ["0x4F604735c1cF31399C6E711D5962b2B3E0225AD3", "USDGLO", 18, "Glo Dollar"],
  ],
  9745: [["0xB8CE59FC3717ada4C02eaDF9682A9e934F625ebb", "USDT0", 6, "USDT0"]],
  42161: [
    ["0xaf88d065e77c8cC2239327C5EDb3A432268e5831", "USDC", 6, "USDC"],
    ["0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1", "DAI", 18, "Dai Stablecoin"],
    ["0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", "USDT", 6, "Tether USD"],
    ["0xfdcC3dd6671eaB0709A4C0f3F53De9a333d80798", "SBC", 18, "SBC"],
    ["0x4F604735c1cF31399C6E711D5962b2B3E0225AD3", "USDGLO", 18, "Glo Dollar"],
    ["0xC9E3df3D230980B45adC623C81C3DF4A73a5350f", "USD+", 6, "USD+"],
  ],
  42220: [
    ["0xceba9300f2b948710d2653dd7b07f33a8b32118c", "USDC", 6, "USDC"],
    ["0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e", "USDT", 6, "Tether USD"],
  ],
  43114: [
    ["0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E", "USDC", 6, "USDC"],
    ["0xd586E7F844cEa2F87f50152665BCbc2C279D8d70", "DAI", 18, "Dai Stablecoin"],
    ["0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7", "USDT", 6, "Tether USD"],
    ["0xf9FB20B8E097904f0aB7d12e9DbeE88f2dcd0F16", "SBC", 18, "SBC"],
    ["0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7", "WAVAX", 18, "Wrapped AVAX"],
    ["0x5E817F2AbCCB9095585D26c2a3ce234a440574Fc", "FRNT", 6, "FRNT"],
    ["0xFd56187DCe1A7c5Ad5aaE9cA3A8827267e69E58a", "TenantToken", 18, "TenantToken (Raindrop)"],
  ],
  84532: [["0x036CbD53842c5426634e7929541eC2318f3dCF7e", "USDC", 6, "USDC"]],
  421614: [["0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d", "USDC", 6, "USDC"]],
  57073: [
    ["0x2D270e6886d130D724215A266106e6832161EAEd", "USDC", 6, "USDC"],
    ["0xe343167631d89B6Ffc58B88d6b7fB0228795491D", "USDG", 6, "Global Dollar"],
  ],
};

const eth: NativeCurrency = { symbol: "ETH", name: "Ether", decimals: 18 };

const nativeCurrencyByChainId: ReadonlyMap<number, NativeCurrency> = new Map<number, NativeCurrency>([
  [1, eth],
  [10, eth],
  [56, { symbol: "BNB", name: "BNB", decimals: 18 }],
  [137, { symbol: "POL", name: "Polygon Ecosystem Token", decimals: 18 }],
  [143, { symbol: "MON", name: "Monad", decimals: 18 }],
  [324, eth],
  [8453, eth],
  [9745, { symbol: "XPL", name: "Plasma", decimals: 18 }],
  [42161, eth],
  [42220, { symbol: "CELO", name: "Celo", decimals: 18 }],
  [43114, { symbol: "AVAX", name: "Avalanche", decimals: 18 }],
  [57073, eth],
  [84532, eth],
  [421614, eth],
  [SOLANA_MAINNET, SolanaChains.nativeCurrency],
  [SOLANA_DEVNET, SolanaChains.nativeCurrency],
  [SOLANA_TESTNET, SolanaChains.nativeCurrency],
]);

const tokensByChainId: ReadonlyMap<number, readonly TokenInfo[]> = new Map(
  Object.entries(rows).map(([chain, list]) => {
    const chainId = Number(chain);
    return [
      chainId,
      list.map(([address, symbol, decimals, name]) => ({ chainId, address, symbol, decimals, name })),
    ];
  }),
);

/**
 * The built-in ERC-20 registry: the tokens balances are batch-read for, and the decimals amounts are
 * scaled by. EVM only; Solana SPL balances are discovered on chain, named from registered tokens.
 */
export const TokenRegistry = {
  chainIds(): number[] {
    return [...tokensByChainId.keys()];
  },

  tokensFor(chainId: number): readonly TokenInfo[] {
    return tokensByChainId.get(chainId) ?? [];
  },

  /** The chain's native currency; an 18-decimal ETH default for an unlisted chain. */
  nativeCurrency(chainId: number): NativeCurrency {
    return nativeCurrencyByChainId.get(chainId) ?? eth;
  },
};
