import { decodeFunctionResult, encodeFunctionData, type Hex, hexToString, parseAbi, trim } from "viem";
import { RainError } from "../../core/RainError";

export const erc20Abi = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function name() view returns (string)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);

export const collateralAbi = parseAbi([
  "function adminNonce() view returns (uint256)",
  "function isAdmin(address _address) view returns (bool)",
]);

export const multicall3Abi = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
  "function getEthBalance(address addr) view returns (uint256 balance)",
]);

export const ERC20Calldata = {
  balanceOf: (owner: string) =>
    encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [owner as Hex] }),
  allowance: (owner: string, spender: string) =>
    encodeFunctionData({ abi: erc20Abi, functionName: "allowance", args: [owner as Hex, spender as Hex] }),
  transfer: (to: string, amount: bigint) =>
    encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to as Hex, amount] }),
  approve: (spender: string, amount: bigint) =>
    encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender as Hex, amount] }),
  decimals: () => encodeFunctionData({ abi: erc20Abi, functionName: "decimals" }),
  symbol: () => encodeFunctionData({ abi: erc20Abi, functionName: "symbol" }),
  name: () => encodeFunctionData({ abi: erc20Abi, functionName: "name" }),
};

/** A strict uint256 from an RPC hex payload; a malformed payload throws rather than reading as zero. */
export function parseUint(hex: string): bigint {
  const clean = hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex;
  if (!clean || !/^[0-9a-fA-F]+$/.test(clean))
    throw new RainError.InternalError(`Malformed hex payload: ${hex}`);
  return BigInt(`0x${clean}`);
}

/**
 * Decodes an ERC-20 `symbol()` / `name()` result: an ABI string, or the legacy `bytes32` form some
 * tokens (MKR) return. `undefined` when it is neither.
 */
export function parseAbiString(hex: string): string | undefined {
  if (!/^0x[0-9a-fA-F]*$/.test(hex) || hex.length < 66) return undefined;
  try {
    const value = decodeFunctionResult({ abi: erc20Abi, functionName: "symbol", data: hex as Hex });
    return value.length > 0 ? value : undefined;
  } catch {
    if (hex.length !== 66) return undefined;
    try {
      const text = hexToString(trim(hex as Hex, { dir: "right" }));
      return /^[\x20-\x7e]+$/.test(text) ? text : undefined;
    } catch {
      return undefined;
    }
  }
}
