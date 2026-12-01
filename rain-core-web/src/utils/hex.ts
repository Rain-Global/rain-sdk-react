import { getAddress } from "viem";
import { RainError } from "../core/RainError";

const ADDRESS_BODY = /^[0-9a-fA-F]{40}$/;

export function strippingHexPrefix(value: string): string {
  return value.startsWith("0x") || value.startsWith("0X") ? value.slice(2) : value;
}

/** True when `address` is 40 hex characters with an optional `0x` prefix (no checksum check). */
export function isEvmAddress(address: string): boolean {
  return ADDRESS_BODY.test(strippingHexPrefix(address));
}

/** Checks shape and any mixed-case checksum, then returns the EIP-55 form; throws `InvalidConfig`. */
export function validateAndChecksum(address: string, paramName: string): `0x${string}` {
  const body = strippingHexPrefix(address);
  if (!ADDRESS_BODY.test(body)) throw new RainError.InvalidConfig(`Invalid ${paramName} format: ${address}`);
  const checksummed = getAddress(`0x${body.toLowerCase()}`);
  const mixedCase = /[a-f]/.test(body) && /[A-F]/.test(body);
  if (mixedCase && body !== checksummed.slice(2)) {
    throw new RainError.InvalidConfig(`Invalid ${paramName} checksum: ${address}`);
  }
  return checksummed;
}

/** Hex (optional `0x`) to bytes, rejecting odd lengths and non-hex; optionally an exact size. */
export function hexToBytes(value: string, expectedByteCount?: number): Uint8Array {
  const clean = strippingHexPrefix(value);
  if (clean.length % 2 !== 0)
    throw new RainError.InvalidConfig(`Invalid hex string: odd length (${clean.length})`);
  if (expectedByteCount !== undefined && clean.length / 2 !== expectedByteCount) {
    throw new RainError.InvalidConfig(
      `Invalid hex string: expected ${expectedByteCount} bytes, got ${clean.length / 2}`,
    );
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < clean.length; i += 2) {
    const byte = Number.parseInt(clean.slice(i, i + 2), 16);
    if (Number.isNaN(byte) || !/^[0-9a-fA-F]{2}$/.test(clean.slice(i, i + 2))) {
      throw new RainError.InvalidConfig(`Invalid hex string: non-hex character at index ${i}`);
    }
    out[i / 2] = byte;
  }
  return out;
}

/** Bytes to lowercase hex, `0x`-prefixed unless `prefix` is false. */
export function bytesToHex(bytes: Uint8Array, prefix = true): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return prefix ? `0x${out}` : out;
}

/** A bigint as `0x`-prefixed minimal hex (`0n` → `"0x0"`), the JSON-RPC quantity format. */
export function toQuantity(value: bigint): `0x${string}` {
  return `0x${value.toString(16)}`;
}
