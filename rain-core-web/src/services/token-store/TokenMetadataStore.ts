import { SolanaChains } from "../../constants/SolanaChains";
import { TokenRegistry } from "../../constants/TokenRegistry";
import { RainLogger } from "../../core/RainLogger";
import type { NativeCurrency } from "../../models/NativeCurrency";
import type { TokenInfo } from "../../models/TokenInfo";
import { isValidDecimals, MAX_DECIMALS } from "../../utils/amounts";
import type { ChainReader } from "../chain-reader/EvmChainReader";
import { TokenInfoValidation } from "./TokenInfoValidation";

const DEFAULT_DECIMALS = 18;

interface Enriched {
  info: TokenInfo;
  decimalsResolved: boolean;
}

/**
 * Token metadata lookup: the built-in registry plus host-registered tokens, then a cached on-chain
 * enrichment (`decimals()` / `symbol()` / `name()`). Registry tokens cannot be overridden.
 *
 * @internal Adapter API.
 */
export class TokenMetadataStore {
  readonly #chainReader: ChainReader;
  readonly #known = new Map<number, TokenInfo[]>();
  readonly #enrichmentCache = new Map<number, Map<string, TokenInfo>>();

  constructor(chainReader: ChainReader, seedTokens: readonly TokenInfo[] = []) {
    this.#chainReader = chainReader;
    for (const chainId of TokenRegistry.chainIds())
      this.#known.set(chainId, [...TokenRegistry.tokensFor(chainId)]);
    for (const token of seedTokens) this.#upsert(token);
  }

  /** Validates the whole list first, then stores every entry before returning. */
  register(tokens: readonly TokenInfo[]): void {
    TokenInfoValidation.requireValid(tokens);
    for (const token of tokens) this.#upsert(token);
  }

  nativeCurrency(chainId: number): NativeCurrency {
    return TokenRegistry.nativeCurrency(chainId);
  }

  registeredTokens(chainId: number): readonly TokenInfo[] {
    return this.#known.get(chainId) ?? [];
  }

  /** Lenient: falls back to 18 decimals when the chain read fails. For display only. */
  async tokenInfo(chainId: number, address: string): Promise<TokenInfo> {
    const { info } = await this.#resolve(chainId, address);
    return isValidDecimals(info.decimals) ? info : { ...info, decimals: DEFAULT_DECIMALS };
  }

  /**
   * Strict: `null` when decimals could not be established, never the 18 default. Throws
   * `InvalidConfig` for chain decimals outside 0...77. Solana resolves from the registry only.
   */
  async resolvedTokenInfo(chainId: number, address: string): Promise<TokenInfo | null> {
    const resolved = await this.#resolve(chainId, address);
    if (!resolved.decimalsResolved) return null;
    TokenInfoValidation.requireValidChainDecimals(resolved.info.decimals, chainId, address);
    return resolved.info;
  }

  async decimals(chainId: number, address: string): Promise<number | null> {
    return (await this.resolvedTokenInfo(chainId, address))?.decimals ?? null;
  }

  async #resolve(chainId: number, address: string): Promise<Enriched> {
    const key = address.toLowerCase();
    const known = this.#known.get(chainId)?.find((t) => t.address.toLowerCase() === key);
    if (known) return { info: known, decimalsResolved: true };
    const cached = this.#enrichmentCache.get(chainId)?.get(key);
    if (cached) return { info: cached, decimalsResolved: true };
    if (SolanaChains.isSolana(chainId)) {
      return {
        info: { chainId, address, symbol: null, decimals: DEFAULT_DECIMALS, name: null },
        decimalsResolved: false,
      };
    }
    const enriched = await this.#enrich(chainId, address);
    const d = enriched.info.decimals;
    if (enriched.decimalsResolved && d >= 0 && d <= MAX_DECIMALS) {
      let chainCache = this.#enrichmentCache.get(chainId);
      if (!chainCache) {
        chainCache = new Map();
        this.#enrichmentCache.set(chainId, chainCache);
      }
      chainCache.set(key, enriched.info);
    }
    return enriched;
  }

  async #enrich(chainId: number, address: string): Promise<Enriched> {
    const [decimals, symbol, name] = await Promise.allSettled([
      this.#chainReader.getDecimals(chainId, address),
      this.#chainReader.getSymbol(chainId, address),
      this.#chainReader.getName(chainId, address),
    ]);
    const resolvedDecimals = decimals.status === "fulfilled" ? decimals.value : undefined;
    if (resolvedDecimals === undefined) {
      RainLogger.warn(
        `Rain SDK: decimals() read failed for token=${address} chainId=${chainId}, falling back to ${DEFAULT_DECIMALS}`,
      );
    }
    return {
      info: {
        chainId,
        address,
        symbol: symbol.status === "fulfilled" ? (symbol.value ?? null) : null,
        decimals: resolvedDecimals ?? DEFAULT_DECIMALS,
        name: name.status === "fulfilled" ? (name.value ?? null) : null,
      },
      decimalsResolved: resolvedDecimals !== undefined,
    };
  }

  #upsert(token: TokenInfo): void {
    const key = token.address.toLowerCase();
    const trusted = TokenRegistry.tokensFor(token.chainId).find((t) => t.address.toLowerCase() === key);
    if (trusted) {
      if (trusted.decimals !== token.decimals || trusted.symbol !== token.symbol) {
        RainLogger.warn(
          `Rain SDK: Ignoring registration of ${token.address} on chain ${token.chainId}: built-in token ${trusted.symbol} (${trusted.decimals} decimals) cannot be overridden`,
        );
      }
      return;
    }
    const list = this.#known.get(token.chainId) ?? [];
    const index = list.findIndex((t) => t.address.toLowerCase() === key);
    if (index >= 0) list[index] = token;
    else list.push(token);
    this.#known.set(token.chainId, list);
  }
}
