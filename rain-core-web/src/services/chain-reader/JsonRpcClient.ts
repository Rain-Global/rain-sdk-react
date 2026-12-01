import { BaseError, HttpRequestError, http, RpcRequestError, TimeoutError } from "viem";
import { isRainError, RainError } from "../../core/RainError";

export interface JsonRpcClientOptions {
  timeoutMs?: number;
  /** Override for tests or custom transports. */
  fetchFn?: typeof fetch;
}

type Request = (args: { method: string; params?: unknown }) => Promise<unknown>;

/**
 * The SDK's one JSON-RPC 2.0 client, on viem's HTTP transport. Shared by the chain readers and the
 * adapters' `eth_*` / Solana calls. A revert maps to `TransactionSimulationFailed` (RAIN_403),
 * connectivity to `NetworkError` (RAIN_301); a `RainError` passes through.
 *
 * @internal
 */
export class JsonRpcClient {
  readonly #timeoutMs: number;
  readonly #fetchFn: typeof fetch | undefined;
  readonly #transports = new Map<string, Request>();

  constructor(options: JsonRpcClientOptions = {}) {
    this.#timeoutMs = options.timeoutMs ?? 10_000;
    this.#fetchFn = options.fetchFn;
  }

  async call<T = unknown>(rpcUrl: string, method: string, params: unknown[] = []): Promise<T> {
    const request = this.#transport(rpcUrl);
    try {
      return (await request({ method, params })) as T;
    } catch (error) {
      throw JsonRpcClient.mapError(error, method);
    }
  }

  /** {@link call}, requiring a string result. */
  async callForHexResult(rpcUrl: string, method: string, params: unknown[] = []): Promise<string> {
    const result = await this.call(rpcUrl, method, params);
    if (typeof result !== "string")
      throw new RainError.InternalError(`Unexpected RPC result for method ${method}`);
    return result;
  }

  #transport(rpcUrl: string): Request {
    let request = this.#transports.get(rpcUrl);
    if (!request) {
      try {
        new URL(rpcUrl);
      } catch {
        throw new RainError.InvalidRpcUrl(rpcUrl);
      }
      const transport = http(rpcUrl, {
        retryCount: 0,
        timeout: this.#timeoutMs,
        fetchOptions: { redirect: "manual" },
        ...(this.#fetchFn ? { fetchFn: this.#fetchFn } : {}),
      });
      request = transport({ retryCount: 0 }).request as Request;
      this.#transports.set(rpcUrl, request);
    }
    return request;
  }

  static mapError(error: unknown, method: string): RainError {
    if (isRainError(error)) return error;
    const text = errorText(error);
    if (/revert/i.test(text)) return new RainError.TransactionSimulationFailed(error);
    if (error instanceof BaseError) {
      const http = error.walk((e) => e instanceof HttpRequestError || e instanceof TimeoutError);
      if (http) {
        const status = http instanceof HttpRequestError ? (http.status ?? -1) : -1;
        const reason =
          status === 0 || (status >= 300 && status < 400)
            ? "the endpoint answered with a redirect, which is not followed"
            : (http as BaseError).shortMessage;
        return new RainError.NetworkError(`RPC ${method} failed: ${reason}`, error);
      }
      const rpc = error.walk((e) => e instanceof RpcRequestError);
      if (rpc) {
        const { code, data } = rpc as RpcRequestError;
        const revertData = typeof data === "string" && /revert/i.test(data);
        if (code === 3 || revertData) {
          return new RainError.TransactionSimulationFailed(error);
        }
        return RainError.fromVendorMessage(text) ?? new RainError.ProviderError(error);
      }
    }
    return RainError.from(error);
  }
}

function errorText(error: unknown): string {
  if (error instanceof BaseError) return `${error.shortMessage} ${error.details ?? ""} ${error.message}`;
  if (error instanceof Error) return error.message;
  return String(error);
}
