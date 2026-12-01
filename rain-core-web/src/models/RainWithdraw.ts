import { RainError } from "../core/RainError";
import { decodeBase64Strict } from "../utils/base64";
import { validateAndChecksum } from "../utils/hex";

/**
 * The addresses a withdrawal needs. Three come from the user's collateral contract as the Rain
 * API returns it (`GET /v1/issuing/users/{userId}/contracts`: `proxyAddress`, `controllerAddress`,
 * `tokens[].address`); the recipient is the host's choice. On Solana these are base58.
 */
export interface RainWithdrawAddresses {
  readonly proxyAddress: string;
  readonly controllerAddress: string;
  readonly tokenAddress: string;
  readonly recipientAddress: string;
  readonly depositAddress?: string | undefined;
}

/**
 * Rain's authorization for one withdrawal, as the Rain API returns it
 * (`GET /v1/issuing/users/{userId}/signatures/withdrawals`), passed through unchanged. The host's
 * backend fetches it; the SDK only consumes it.
 */
export interface RainAdminSignature {
  /** Base64 of the 32-byte salt Rain signed with, on every chain. */
  readonly salt: string;
  /** EVM: `0x` hex of 65 bytes. Solana: base64 of the 64-byte ed25519 signature. */
  readonly signature: string;
  /** Unix seconds, or ISO-8601 with `Z` or a numeric offset. */
  readonly expiresAt: string;
}

export const RainWithdrawAddresses = {
  /** A copy with every address EIP-55 checksummed; throws `InvalidConfig` on a malformed one. */
  validated(addresses: RainWithdrawAddresses): RainWithdrawAddresses {
    return {
      ...addresses,
      proxyAddress: validateAndChecksum(addresses.proxyAddress, "proxyAddress"),
      controllerAddress: validateAndChecksum(addresses.controllerAddress, "controllerAddress"),
      tokenAddress: validateAndChecksum(addresses.tokenAddress, "tokenAddress"),
      recipientAddress: validateAndChecksum(addresses.recipientAddress, "recipientAddress"),
    };
  },
} as const;

/** Byte length of Rain's authorization salt on every chain. */
export const RAIN_SIGNATURE_SALT_LENGTH = 32;

/** `RainAdminSignature.salt` decoded to its 32 bytes; throws `InvalidConfig`. */
export function decodeSignatureSalt(salt: string): Uint8Array {
  const bytes = decodeBase64Strict(salt);
  if (!bytes) throw new RainError.InvalidConfig("RainAdminSignature.salt is not valid base64");
  if (bytes.length !== RAIN_SIGNATURE_SALT_LENGTH) {
    throw new RainError.InvalidConfig(
      `RainAdminSignature.salt must be ${RAIN_SIGNATURE_SALT_LENGTH} bytes, got ${bytes.length}`,
    );
  }
  return bytes;
}

const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * `expiresAt` as unix seconds. Accepts unix seconds and ISO-8601 with `Z` or a numeric offset. An
 * integer is always seconds. Throws `InvalidConfig` for anything else or a pre-epoch value.
 */
export function parseSignatureExpiry(value: string): bigint {
  const trimmed = value.trim();
  let seconds: bigint | undefined;
  if (/^-?\d+$/.test(trimmed)) {
    seconds = BigInt(trimmed);
  } else if (ISO_WITH_ZONE.test(trimmed)) {
    const ms = Date.parse(trimmed);
    if (!Number.isNaN(ms)) seconds = BigInt(Math.floor(ms / 1000));
  }
  if (seconds === undefined) {
    throw new RainError.InvalidConfig(
      `Invalid expiresAt format: '${value}'. Expected unix seconds or an ISO-8601 instant, with Z or a numeric offset.`,
    );
  }
  if (seconds < 0n)
    throw new RainError.InvalidConfig(`Invalid expiresAt: '${value}' lies before the unix epoch`);
  return seconds;
}
