import { TokenRegistry } from "../../constants/TokenRegistry";
import { noRpcEndpointConfigured, RainError } from "../../core/RainError";
import { RainLogger } from "../../core/RainLogger";
import { Balance } from "../../models/Balance";
import type { Token } from "../../models/Token";
import type { TokenInfo } from "../../models/TokenInfo";
import { isEvmAddress } from "../../utils/hex";
import { ERC20Calldata, parseAbiString, parseUint } from "./abi";
import { JsonRpcClient } from "./JsonRpcClient";
import { Multicall3 } from "./Multicall3";

/** A mined transaction's outcome, and the block to read its effects at. */
export interface MinedReceipt {
  readonly succeeded: boolean;
  /** Hex quantity, usable as an `eth_call` block tag. */
  readonly blockNumber: string;
}

/**
 * Read-only EVM chain access, independent of any wallet vendor.
 *
 * @internal Adapter API.
 */
export interface ChainReader {
  getNativeBalance(chainId: number, walletAddress: string): Promise<bigint>;
  getErc20Balance(chainId: number, tokenAddress: string, walletAddress: string): Promise<bigint>;
  /** Native balance (always first) plus each token's; a failing token is omitted, a failing native read throws. */
  getBalances(chainId: number, walletAddress: string, tokens: readonly TokenInfo[]): Promise<Balance[]>;
  getBalance(chainId: number, walletAddress: string, token: Token, tokenInfo?: TokenInfo): Promise<Balance>;
  getDecimals(chainId: number, tokenAddress: string): Promise<number>;
  getSymbol(chainId: number, tokenAddress: string): Promise<string | undefined>;
  getName(chainId: number, tokenAddress: string): Promise<string | undefined>;
  getErc20Allowance(
    chainId: number,
    tokenAddress: string,
    owner: string,
    spender: string,
    atBlock?: string,
  ): Promise<bigint>;
  /** `null` while the transaction is pending. */
  getTransactionReceipt(chainId: number, transactionHash: string): Promise<MinedReceipt | null>;
  /** Raw `eth_call`; returns the hex result. */
  ethCall(chainId: number, to: string, data: string, block?: string): Promise<string>;
}

const TX_HASH = /^0x[0-9a-fA-F]{64}$/;
const HEX_QUANTITY = /^0[xX][0-9a-fA-F]+$/;

/**
 * EVM {@link ChainReader}: Multicall3 `aggregate3` for batched balances where a deployment is known,
 * parallel `eth_call`s elsewhere.
 *
 * @internal
 */
export class EvmChainReader implements ChainReader {
  readonly #rpc: JsonRpcClient;
  readonly #rpcEndpoints: Readonly<Record<number, string>>;

  constructor(rpcEndpoints: Readonly<Record<number, string>>, rpc: JsonRpcClient = new JsonRpcClient()) {
    this.#rpcEndpoints = rpcEndpoints;
    this.#rpc = rpc;
  }

  async getNativeBalance(chainId: number, walletAddress: string): Promise<bigint> {
    const rpcUrl = this.#rpcUrl(chainId);
    validate(walletAddress, "wallet address");
    return parseUint(await this.#rpc.callForHexResult(rpcUrl, "eth_getBalance", [walletAddress, "latest"]));
  }

  async getErc20Balance(chainId: number, tokenAddress: string, walletAddress: string): Promise<bigint> {
    validate(walletAddress, "wallet address");
    validate(tokenAddress, "token address");
    return parseUint(await this.ethCall(chainId, tokenAddress, ERC20Calldata.balanceOf(walletAddress)));
  }

  async getBalances(
    chainId: number,
    walletAddress: string,
    tokens: readonly TokenInfo[],
  ): Promise<Balance[]> {
    const rpcUrl = this.#rpcUrl(chainId);
    validate(walletAddress, "wallet address");
    const multicall = Multicall3.address(chainId);
    return multicall
      ? this.#viaMulticall(rpcUrl, chainId, multicall, walletAddress, tokens)
      : this.#viaParallelCalls(rpcUrl, chainId, walletAddress, tokens);
  }

  async getBalance(
    chainId: number,
    walletAddress: string,
    token: Token,
    tokenInfo?: TokenInfo,
  ): Promise<Balance> {
    const rpcUrl = this.#rpcUrl(chainId);
    validate(walletAddress, "wallet address");
    if (token.type === "native") {
      const hex = await this.#rpc.callForHexResult(rpcUrl, "eth_getBalance", [walletAddress, "latest"]);
      return nativeBalance(chainId, hex);
    }
    validate(token.address, "token address");
    const hex = await this.ethCall(chainId, token.address, ERC20Calldata.balanceOf(walletAddress));
    const info = tokenInfo ?? { chainId, address: token.address, symbol: null, decimals: 18 };
    return tokenBalance(chainId, info, hex);
  }

  async getDecimals(chainId: number, tokenAddress: string): Promise<number> {
    validate(tokenAddress, "token address");
    const value = parseUint(await this.ethCall(chainId, tokenAddress, ERC20Calldata.decimals()));
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new RainError.InternalError(`decimals() of ${tokenAddress} is out of range: ${value}`);
    }
    return Number(value);
  }

  async getSymbol(chainId: number, tokenAddress: string): Promise<string | undefined> {
    validate(tokenAddress, "token address");
    return parseAbiString(await this.ethCall(chainId, tokenAddress, ERC20Calldata.symbol()));
  }

  async getName(chainId: number, tokenAddress: string): Promise<string | undefined> {
    validate(tokenAddress, "token address");
    return parseAbiString(await this.ethCall(chainId, tokenAddress, ERC20Calldata.name()));
  }

  async getErc20Allowance(
    chainId: number,
    tokenAddress: string,
    owner: string,
    spender: string,
    atBlock = "latest",
  ): Promise<bigint> {
    validate(tokenAddress, "token address");
    validate(owner, "owner address");
    validate(spender, "spender address");
    return parseUint(
      await this.ethCall(chainId, tokenAddress, ERC20Calldata.allowance(owner, spender), atBlock),
    );
  }

  async getTransactionReceipt(chainId: number, transactionHash: string): Promise<MinedReceipt | null> {
    if (!TX_HASH.test(transactionHash)) {
      throw new RainError.InvalidConfig(`Invalid transaction hash: ${transactionHash}`);
    }
    const rpcUrl = this.#rpcUrl(chainId);
    const receipt = await this.#rpc.call<unknown>(rpcUrl, "eth_getTransactionReceipt", [transactionHash]);
    if (receipt === null || receipt === undefined) return null;
    if (typeof receipt !== "object") {
      throw new RainError.InternalError(`Malformed transaction receipt for ${transactionHash}`);
    }
    const { status, blockNumber } = receipt as { status?: unknown; blockNumber?: unknown };
    if (typeof status !== "string") {
      throw new RainError.InternalError(`Transaction receipt for ${transactionHash} carries no status field`);
    }
    if (typeof blockNumber !== "string") {
      throw new RainError.InternalError(
        `Transaction receipt for ${transactionHash} carries no blockNumber field`,
      );
    }
    if (!HEX_QUANTITY.test(blockNumber)) {
      throw new RainError.InternalError(
        `Malformed receipt blockNumber for ${transactionHash}: ${blockNumber}`,
      );
    }
    const parsed = parseUint(status);
    if (parsed !== 0n && parsed !== 1n) {
      throw new RainError.InternalError(
        `Malformed transaction receipt status for ${transactionHash}: ${status}`,
      );
    }
    return { succeeded: parsed === 1n, blockNumber };
  }

  /** A node that has not reached `block` errors rather than answering from older state. */
  async ethCall(chainId: number, to: string, data: string, block = "latest"): Promise<string> {
    return this.#rpc.callForHexResult(this.#rpcUrl(chainId), "eth_call", [{ to, data }, block]);
  }

  async #viaMulticall(
    rpcUrl: string,
    chainId: number,
    multicall: string,
    walletAddress: string,
    tokens: readonly TokenInfo[],
  ): Promise<Balance[]> {
    const balanceOf = ERC20Calldata.balanceOf(walletAddress);
    const calls = [
      { target: multicall, allowFailure: true, callData: Multicall3.encodeGetEthBalance(walletAddress) },
      ...tokens.map((t) => ({ target: t.address, allowFailure: true, callData: balanceOf })),
    ];
    const hex = await this.#rpc.callForHexResult(rpcUrl, "eth_call", [
      { to: multicall, data: Multicall3.encodeAggregate3(calls) },
      "latest",
    ]);
    let results: ReturnType<typeof Multicall3.decodeAggregate3Result>;
    try {
      results = Multicall3.decodeAggregate3Result(hex);
    } catch (error) {
      throw new RainError.InternalError(`Malformed Multicall3 response on chain ${chainId}`, error);
    }
    if (results.length !== tokens.length + 1) {
      throw new RainError.InternalError(
        `Multicall3 returned ${results.length} results, expected ${tokens.length + 1} on chain ${chainId}`,
      );
    }
    const [native, ...rest] = results;
    if (!native?.success) {
      throw new RainError.InternalError(`Multicall3 native balance call reverted on chain ${chainId}`);
    }
    const output = [nativeBalance(chainId, native.returnData)];
    tokens.forEach((token, i) => {
      const result = rest[i];
      if (!result?.success) {
        RainLogger.warn(`Rain SDK: balanceOf reverted for ${token.address} on chain ${chainId}, omitting`);
        return;
      }
      try {
        output.push(tokenBalance(chainId, token, result.returnData));
      } catch {
        RainLogger.warn(
          `Rain SDK: malformed balanceOf payload for ${token.address} on chain ${chainId}, omitting`,
        );
      }
    });
    return output;
  }

  async #viaParallelCalls(
    rpcUrl: string,
    chainId: number,
    walletAddress: string,
    tokens: readonly TokenInfo[],
  ): Promise<Balance[]> {
    const nativeHex = await this.#rpc.callForHexResult(rpcUrl, "eth_getBalance", [walletAddress, "latest"]);
    const native = nativeBalance(chainId, nativeHex);
    const balanceOf = ERC20Calldata.balanceOf(walletAddress);
    const settled = await Promise.all(
      tokens.map(async (token) => {
        try {
          const hex = await this.#rpc.callForHexResult(rpcUrl, "eth_call", [
            { to: token.address, data: balanceOf },
            "latest",
          ]);
          return tokenBalance(chainId, token, hex);
        } catch (error) {
          RainLogger.warn(`Rain SDK: balanceOf failed for ${token.address} on chain ${chainId}, omitting`, {
            code: (error as { code?: string }).code,
          });
          return undefined;
        }
      }),
    );
    return [native, ...settled.filter((b): b is Balance => b !== undefined)];
  }

  #rpcUrl(chainId: number): string {
    const url = this.#rpcEndpoints[chainId];
    if (!url) throw noRpcEndpointConfigured(chainId);
    try {
      new URL(url);
    } catch {
      throw new RainError.InvalidConfig(`Invalid RPC URL for chainId=${chainId}: ${url}`);
    }
    return url;
  }
}

function validate(address: string, label: string): void {
  if (!isEvmAddress(address)) throw new RainError.InternalError(`Invalid Ethereum ${label}: ${address}`);
}

function nativeBalance(chainId: number, hex: string): Balance {
  const native = TokenRegistry.nativeCurrency(chainId);
  return Balance.create({
    token: { type: "native" },
    chainId,
    rawAmount: parseUint(hex),
    decimals: native.decimals,
    symbol: native.symbol,
    name: native.name,
  });
}

function tokenBalance(chainId: number, token: TokenInfo, hex: string): Balance {
  return Balance.create({
    token: { type: "contract", address: token.address },
    chainId,
    rawAmount: parseUint(hex),
    decimals: token.decimals,
    symbol: token.symbol ?? undefined,
    name: token.name ?? undefined,
  });
}
