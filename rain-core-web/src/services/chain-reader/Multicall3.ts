import { decodeFunctionResult, encodeFunctionData, type Hex } from "viem";
import { multicall3Abi } from "./abi";

export const MULTICALL3_CANONICAL_ADDRESS = "0xcA11bde05977b3631167028862bE2a173976CA11";
/** zkSync Era derives addresses differently; the project ships a separate deployment there. */
export const MULTICALL3_ZKSYNC_ERA_ADDRESS = "0xF9cda624FBC7e059355ce98a31693d299FACd963";

const deployments: ReadonlyMap<number, string> = new Map([
  [1, MULTICALL3_CANONICAL_ADDRESS],
  [10, MULTICALL3_CANONICAL_ADDRESS],
  [56, MULTICALL3_CANONICAL_ADDRESS],
  [137, MULTICALL3_CANONICAL_ADDRESS],
  [143, MULTICALL3_CANONICAL_ADDRESS],
  [324, MULTICALL3_ZKSYNC_ERA_ADDRESS],
  [8453, MULTICALL3_CANONICAL_ADDRESS],
  [9745, MULTICALL3_CANONICAL_ADDRESS],
  [42161, MULTICALL3_CANONICAL_ADDRESS],
  [42220, MULTICALL3_CANONICAL_ADDRESS],
  [43114, MULTICALL3_CANONICAL_ADDRESS],
  [57073, MULTICALL3_CANONICAL_ADDRESS],
  [84532, MULTICALL3_CANONICAL_ADDRESS],
  [421614, MULTICALL3_CANONICAL_ADDRESS],
]);

export interface Call3 {
  target: string;
  allowFailure: boolean;
  callData: string;
}

export interface Call3Result {
  success: boolean;
  returnData: string;
}

/** Multicall3 (https://www.multicall3.com) deployments and `aggregate3` encoding. */
export const Multicall3 = {
  address(chainId: number): string | undefined {
    return deployments.get(chainId);
  },

  deployedChainIds(): number[] {
    return [...deployments.keys()];
  },

  encodeAggregate3(calls: Call3[]): Hex {
    return encodeFunctionData({
      abi: multicall3Abi,
      functionName: "aggregate3",
      args: [
        calls.map((c) => ({
          target: c.target as Hex,
          allowFailure: c.allowFailure,
          callData: c.callData as Hex,
        })),
      ],
    });
  },

  encodeGetEthBalance(address: string): Hex {
    return encodeFunctionData({ abi: multicall3Abi, functionName: "getEthBalance", args: [address as Hex] });
  },

  decodeAggregate3Result(hex: string): Call3Result[] {
    const results = decodeFunctionResult({
      abi: multicall3Abi,
      functionName: "aggregate3",
      data: hex as Hex,
    });
    return results.map((r) => ({ success: r.success, returnData: r.returnData }));
  },
};
