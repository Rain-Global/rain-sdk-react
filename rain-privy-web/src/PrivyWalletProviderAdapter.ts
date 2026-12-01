import {
  type Balance,
  Capability,
  type EvmTransactionRequest,
  fromBaseUnits,
  isRainError,
  ProviderId,
  RainError,
  type RainTransaction,
  type SendTokenParams,
  type Token,
  toBaseUnits,
  type UnsignedSolanaTransfer,
  type WalletProvider,
} from "@rainxyz/core";
import {
  type ChainReader,
  ERC20Calldata,
  encodeBase64,
  isPositiveDecimal,
  type JsonRpcClient,
  noRpcEndpointConfigured,
  type RainSolanaSupport,
  SOLANA_DEVNET,
  SOLANA_MAINNET,
  SOLANA_TESTNET,
  SolanaChains,
  type TokenMetadataStore,
  toQuantity,
} from "@rainxyz/core/adapter";
import type { PrivySessionCoordinator } from "./PrivySessionCoordinator";
import type { PrivyEthereumWallet, PrivySolanaWallet } from "./PrivyWallets";

export const privyCapabilities: ReadonlySet<Capability> = new Set([
  Capability.export,
  Capability.recovery,
  Capability.multiChain,
]);

const NATIVE_DECIMALS = 18;
const WALLET_STANDARD_CHAIN: Readonly<Record<number, string>> = {
  [SOLANA_MAINNET]: "solana:mainnet",
  [SOLANA_DEVNET]: "solana:devnet",
  [SOLANA_TESTNET]: "solana:testnet",
};

export interface PrivyWalletProviderAdapterOptions {
  ethereumWallet: PrivyEthereumWallet;
  solanaWallet?: PrivySolanaWallet | undefined;
  walletAddress?: string | undefined;
  sessions: PrivySessionCoordinator;
  rpcEndpoints: Readonly<Record<number, string>>;
  jsonRpc: JsonRpcClient;
  chainReader: ChainReader;
  solana: RainSolanaSupport;
  tokenStore: TokenMetadataStore;
}

/**
 * {@link WalletProvider} over the host's Privy embedded wallets. Privy signs and broadcasts EVM
 * sends and signs Solana transactions; every read, and Solana broadcast, uses Rain's RPC endpoints.
 */
export class PrivyWalletProviderAdapter implements WalletProvider {
  readonly id = ProviderId.privy;
  readonly capabilities = privyCapabilities;

  readonly #options: PrivyWalletProviderAdapterOptions;
  #sendQueue: Promise<unknown> = Promise.resolve();

  constructor(options: PrivyWalletProviderAdapterOptions) {
    this.#options = options;
  }

  getWalletAddress(chainId?: number): Promise<string> {
    return this.#guard(async () =>
      chainId !== undefined && SolanaChains.isSolana(chainId)
        ? this.#solanaWallet().address
        : this.#evmAddress(),
    );
  }

  sendNativeToken(chainId: number, toAddress: string, amount: string): Promise<string> {
    return this.#guard(async () => {
      if (SolanaChains.isSolana(chainId)) {
        const from = this.#solanaWallet().address;
        const unsigned = await this.#options.solana.composeNativeTransfer({
          chainId,
          from,
          to: toAddress,
          amount,
        });
        return this.#broadcastSolana(chainId, unsigned);
      }
      const value = positiveBaseUnits(amount, this.#options.tokenStore.nativeCurrency(chainId).decimals);
      return this.#sendEvm({
        chainId,
        from: this.#evmAddress(),
        to: toAddress,
        data: "0x",
        value: toQuantity(value),
      });
    });
  }

  sendToken(params: SendTokenParams): Promise<string> {
    return this.#guard(async () => {
      const { chainId } = params;
      if (SolanaChains.isSolana(chainId)) {
        const unsigned = await this.#options.solana.composeSplTransfer({
          chainId,
          from: this.#solanaWallet().address,
          mint: params.contractAddress,
          to: params.toAddress,
          amount: params.amount,
        });
        return this.#broadcastSolana(chainId, unsigned);
      }
      const amount = positiveBaseUnits(params.amount, params.decimals);
      return this.#sendEvm({
        chainId,
        from: this.#evmAddress(),
        to: params.contractAddress,
        data: ERC20Calldata.transfer(params.toAddress, amount),
        value: "0x0",
      });
    });
  }

  sendTransaction(request: EvmTransactionRequest): Promise<string> {
    return this.#guard(() => {
      requireEvm(request.chainId, "sendTransaction");
      return this.#sendEvm(request);
    });
  }

  sendSolanaTransaction(chainId: number, unsigned: UnsignedSolanaTransfer): Promise<string> {
    return this.#guard(() => this.#broadcastSolana(chainId, unsigned));
  }

  signTypedData(chainId: number, walletAddress: string, typedDataJson: string): Promise<string> {
    return this.#guard(async () => {
      requireEvm(chainId, "signTypedData");
      const signature = await this.#options.sessions.executeWrite(async () => {
        const provider = await this.#options.ethereumWallet.getEthereumProvider();
        return provider.request({ method: "eth_signTypedData_v4", params: [walletAddress, typedDataJson] });
      });
      if (typeof signature !== "string")
        throw new RainError.InternalError("eth_signTypedData_v4 returned no signature");
      return signature;
    });
  }

  estimateTransactionFee(request: EvmTransactionRequest): Promise<string> {
    return this.#guard(async () => {
      requireEvm(request.chainId, "estimateTransactionFee");
      const url = this.#rpcUrl(request.chainId);
      const gas = await this.#options.jsonRpc.callForHexResult(url, "eth_estimateGas", [txObject(request)]);
      const gasPrice = await this.#options.jsonRpc.callForHexResult(url, "eth_gasPrice", []);
      return fromBaseUnits(BigInt(gas) * BigInt(gasPrice), NATIVE_DECIMALS);
    });
  }

  getBalance(chainId: number, token: Token): Promise<Balance> {
    return this.#guard(async () => {
      const { tokenStore } = this.#options;
      if (SolanaChains.isSolana(chainId)) {
        const registered =
          token.type === "contract"
            ? tokenStore.registeredTokens(chainId).find((t) => t.address === token.address)
            : undefined;
        return this.#options.solana.getBalance(chainId, this.#solanaWallet().address, token, registered);
      }
      const info = token.type === "contract" ? await tokenStore.tokenInfo(chainId, token.address) : undefined;
      return this.#options.chainReader.getBalance(chainId, this.#evmAddress(), token, info);
    });
  }

  getBalances(chainId: number): Promise<Balance[]> {
    return this.#guard(async () => {
      const tokens = this.#options.tokenStore.registeredTokens(chainId);
      const all = SolanaChains.isSolana(chainId)
        ? await this.#options.solana.getBalances(chainId, this.#solanaWallet().address, tokens)
        : await this.#options.chainReader.getBalances(chainId, this.#evmAddress(), tokens);
      return all.filter((balance, index) => index === 0 || balance.rawAmount > 0n);
    });
  }

  /** Privy's React SDK exposes no transaction-history API, so this is always empty. */
  async getTransactions(): Promise<RainTransaction[]> {
    return [];
  }

  async #guard<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw RainError.from(error);
    }
  }

  #evmAddress(): string {
    const address = this.#options.walletAddress ?? this.#options.ethereumWallet.address;
    if (!address) throw new RainError.WalletUnavailable("Privy has no embedded Ethereum wallet");
    return address;
  }

  #solanaWallet(): PrivySolanaWallet {
    const wallet = this.#options.solanaWallet;
    if (!wallet?.address)
      throw new RainError.WalletUnavailable("PrivyConfig.solanaWallet is required on Solana");
    return wallet;
  }

  #rpcUrl(chainId: number): string {
    const url = this.#options.rpcEndpoints[chainId];
    if (!url) throw noRpcEndpointConfigured(chainId);
    return url;
  }

  async #sendEvm(request: EvmTransactionRequest): Promise<string> {
    const url = this.#rpcUrl(request.chainId);
    const tx = txObject(request);
    try {
      await this.#options.jsonRpc.call(url, "eth_call", [tx, "latest"]);
    } catch (error) {
      if (
        isRainError(error) &&
        (error.kind === "insufficientFunds" || error.kind === "transactionSimulationFailed")
      ) {
        throw error;
      }
      throw new RainError.TransactionSimulationFailed(error);
    }
    const hash = await this.#serialized(() =>
      this.#options.sessions.executeWrite(async () => {
        const wallet = this.#options.ethereumWallet;
        await wallet.switchChain(request.chainId);
        const provider = await wallet.getEthereumProvider();
        return provider.request({ method: "eth_sendTransaction", params: [tx] });
      }),
    );
    if (typeof hash !== "string" || !hash) {
      throw new RainError.InternalError("eth_sendTransaction returned no transaction hash");
    }
    return hash;
  }

  /** Switching chain mutates the shared wallet, so each switch-and-send pair runs alone. */
  #serialized<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#sendQueue.then(work, work);
    this.#sendQueue = run.catch(() => undefined);
    return run;
  }

  async #broadcastSolana(chainId: number, unsigned: UnsignedSolanaTransfer): Promise<string> {
    const chain = WALLET_STANDARD_CHAIN[chainId];
    if (!chain) throw new RainError.InvalidConfig(`Not a known Solana chainId: ${chainId}`);
    this.#rpcUrl(chainId);
    const wallet = this.#solanaWallet();
    const { signedTransaction } = await this.#options.sessions.executeWrite(() =>
      wallet.signTransaction({ transaction: unsigned.transaction, chain }),
    );
    return this.#options.solana.rpcClient.sendTransaction(chainId, encodeBase64(signedTransaction));
  }
}

function requireEvm(chainId: number, operation: string): void {
  if (!SolanaChains.isSolana(chainId)) return;
  throw new RainError.InvalidConfig(
    `Privy provider does not support ${operation} on Solana; use sendNative for SOL transfers`,
  );
}

function txObject(request: EvmTransactionRequest): Record<string, string> {
  const tx: Record<string, string> = {
    from: request.from,
    to: request.to,
    value: request.value || "0x0",
  };
  if (request.data && request.data !== "0x") tx.data = request.data;
  return tx;
}

function positiveBaseUnits(amount: string, decimals: number): bigint {
  const value = toBaseUnits(amount, decimals);
  if (!isPositiveDecimal(amount))
    throw new RainError.InvalidAmount(amount, "amount must be greater than zero");
  return value;
}
