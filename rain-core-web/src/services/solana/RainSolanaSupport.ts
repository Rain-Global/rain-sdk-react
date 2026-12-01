import { SolanaChains } from "../../constants/SolanaChains";
import type { Balance } from "../../models/Balance";
import { Token } from "../../models/Token";
import type { TokenInfo } from "../../models/TokenInfo";
import type { UnsignedSolanaTransfer } from "../../models/UnsignedSolanaTransfer";
import type { JsonRpcClient } from "../chain-reader/JsonRpcClient";
import { SolanaChainReader } from "./SolanaChainReader";
import { SolanaCollateralWithdrawComposer } from "./SolanaCollateralWithdraw";
import { SolanaRpcClient } from "./SolanaRpcClient";
import { SolanaTransferComposer } from "./SolanaTransferComposer";

/**
 * Core's Solana stack for wallet adapters: transfer composition with every preflight, balance reads,
 * and the collateral withdraw composer. Signing and broadcasting stay with the adapter.
 *
 * @internal Adapter API.
 */
export class RainSolanaSupport {
  readonly rpcClient: SolanaRpcClient;
  readonly chainReader: SolanaChainReader;
  readonly transferComposer: SolanaTransferComposer;
  readonly withdrawComposer: SolanaCollateralWithdrawComposer;

  constructor(rpcEndpoints: Readonly<Record<number, string>>, rpc: JsonRpcClient) {
    this.rpcClient = new SolanaRpcClient(rpcEndpoints, rpc);
    this.chainReader = new SolanaChainReader(this.rpcClient);
    this.transferComposer = new SolanaTransferComposer(this.rpcClient);
    this.withdrawComposer = new SolanaCollateralWithdrawComposer(this.rpcClient);
  }

  isSolanaChain(chainId: number): boolean {
    return SolanaChains.isSolana(chainId);
  }

  composeNativeTransfer(params: {
    chainId: number;
    from: string;
    to: string;
    amount: string;
  }): Promise<UnsignedSolanaTransfer> {
    return this.transferComposer.composeNative(params);
  }

  composeSplTransfer(params: {
    chainId: number;
    from: string;
    mint: string;
    to: string;
    amount: string;
    sponsoredFees?: boolean;
  }): Promise<UnsignedSolanaTransfer> {
    return this.transferComposer.composeSplToken(params);
  }

  getBalance(
    chainId: number,
    walletAddress: string,
    token: Token = Token.native,
    tokenInfo?: TokenInfo,
  ): Promise<Balance> {
    return this.chainReader.getBalance(chainId, walletAddress, token, tokenInfo);
  }

  getBalances(chainId: number, walletAddress: string, tokens: readonly TokenInfo[] = []): Promise<Balance[]> {
    return this.chainReader.getBalances(chainId, walletAddress, tokens);
  }

  latestBlockhash(chainId: number): Promise<string> {
    return this.rpcClient.getLatestBlockhash(chainId);
  }
}
