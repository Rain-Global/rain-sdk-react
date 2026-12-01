import type { SessionBackend, SessionSnapshot } from "@rainxyz/core/adapter";
import type { TurnkeyClient } from "@turnkey/core";
import { isTurnkeyAuthFailure, isTurnkeyTransient } from "./TurnkeyErrorMapping";

/** The slice of `@turnkey/core`'s `TurnkeyClient` the adapter calls. */
export type TurnkeyClientLike = Pick<
  TurnkeyClient,
  | "getSession"
  | "refreshSession"
  | "fetchWallets"
  | "ethSendTransaction"
  | "solSendTransaction"
  | "exportWallet"
  | "exportWalletAccount"
> & {
  readonly httpClient: Pick<
    TurnkeyClient["httpClient"],
    | "getNonces"
    | "getSendTransactionStatus"
    | "getWalletAddressBalances"
    | "getActivities"
    | "listEthTransactionHistory"
    | "listSolTransactionHistory"
    | "signRawPayload"
  >;
};

export interface TurnkeySessionInfo extends SessionSnapshot {
  readonly organizationId: string;
  readonly userId: string;
}

export function turnkeySessionBackend(
  client: Pick<TurnkeyClient, "getSession" | "refreshSession">,
  exclusive?: <T>(task: () => Promise<T>) => Promise<T>,
): SessionBackend<TurnkeySessionInfo> {
  return {
    async readSession() {
      const session = await client.getSession();
      if (!session) return undefined;
      return {
        expiresAtEpochSeconds: session.expiry,
        organizationId: session.organizationId,
        userId: session.userId,
      };
    },
    async refresh(expirationSeconds) {
      await client.refreshSession(
        expirationSeconds === null ? {} : { expirationSeconds: String(expirationSeconds) },
      );
    },
    isAuthFailure: isTurnkeyAuthFailure,
    isTransient: isTurnkeyTransient,
    ...(exclusive ? { exclusive } : {}),
  };
}
