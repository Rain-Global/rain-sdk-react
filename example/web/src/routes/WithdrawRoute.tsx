import {
  fromBaseUnits,
  type RainAdminSignature,
  RainChain,
  type RainClient,
  type RainWithdrawAddresses,
  toBaseUnits,
} from "@rainxyz/core";
import { useState } from "react";
import { RainApiError } from "../sdk/RainApiClient";
import { RainSession, useSession } from "../sdk/RainSession";
import { SampleLog } from "../sdk/SampleLog";
import { type WalletChain, WalletChains } from "../sdk/WalletChain";
import {
  ApiKeyWarning,
  Banner,
  Button,
  Card,
  ErrorText,
  Field,
  Mono,
  Select,
  styles,
} from "../ui/components";
import { useAction } from "../ui/useAction";
import { RequireClient } from "./RequireClient";

export function WithdrawRoute() {
  const { rainApi } = useSession();
  return (
    <>
      <ApiKeyWarning />
      {rainApi?.userId ? (
        <RequireClient>
          {({ client, session }) => (
            <Withdraw key={session.chain.chainId} client={client} chain={session.chain} />
          )}
        </RequireClient>
      ) : (
        <Banner tone="info">
          Enter a Rain Api-Key and user id on Home to load your collateral contract.
        </Banner>
      )}
    </>
  );
}

interface TokenOption {
  readonly address: string;
  readonly label: string;
  readonly balance: string;
  /** Unresolved decimals disable the token: a guess would scale the withdrawal wrongly. */
  readonly decimals: number | undefined;
}

interface LoadedContract {
  readonly chainId: number;
  readonly proxyAddress: string;
  readonly controllerAddress: string;
  readonly depositAddress: string | undefined;
  readonly adminAddress: string;
  readonly tokens: readonly TokenOption[];
}

interface CachedSignature {
  readonly key: string;
  readonly signature: RainAdminSignature;
}

/** Rounds down to the token's precision, so the amount signed for and the amount sent agree. */
function roundDown(amount: string, decimals: number): string {
  const [whole = "0", fraction = ""] = amount.trim().split(".");
  const kept = fraction.slice(0, decimals).replace(/0+$/, "");
  return kept ? `${whole || "0"}.${kept}` : whole || "0";
}

function Withdraw({ client, chain }: { client: RainClient; chain: WalletChain }) {
  const [contract, setContract] = useState<LoadedContract | null>(null);
  const [tokenAddress, setTokenAddress] = useState("");
  const [amount, setAmount] = useState("");
  const [recipient, setRecipient] = useState("");
  const [cached, setCached] = useState<CachedSignature | null>(null);
  const [result, setResult] = useState<{ kind: "hash" | "text"; value: string } | null>(null);
  const { busy, error, setError, run } = useAction();

  const token = contract?.tokens.find((t) => t.address === tokenAddress);
  const isSolana = contract ? RainChain.isSolana(contract.chainId) : chain.isSolana;
  const contractChain = contract ? WalletChains.from(contract.chainId) : undefined;

  const invalidate = () => setCached(null);

  const load = () =>
    run("Withdraw.contract", async () => {
      setResult(null);
      const address = await client.getWalletAddress(chain.chainId);
      setRecipient(address);
      const found = await RainSession.fetchCollateralContract(chain);
      if (!found) {
        setContract(null);
        setError(`No collateral contract on ${chain.displayName}`);
        return;
      }
      const tokens = found.tokens.map((t) => ({
        address: t.address,
        label: `${t.symbol ?? "Token"} · ${t.balance}${t.decimals === undefined ? " (decimals unresolved)" : ""}`,
        balance: t.balance,
        decimals: t.decimals,
      }));
      setContract({
        chainId: found.chainId,
        proxyAddress: found.proxyAddress,
        controllerAddress: found.controllerAddress,
        depositAddress: found.depositAddress,
        adminAddress: found.adminAddresses[0] ?? "",
        tokens,
      });
      setTokenAddress(tokens.find((t) => t.decimals !== undefined)?.address ?? "");
      invalidate();
      SampleLog.i("Withdraw.contract", `contract=${found.proxyAddress} tokens=${tokens.length}`);
    });

  const withSignature = (
    label: string,
    override: string | undefined,
    action: (options: {
      chainId: number;
      addresses: RainWithdrawAddresses;
      amount: string;
      decimals: number;
      adminSignature: RainAdminSignature;
    }) => Promise<void>,
  ) =>
    run(label, async () => {
      setResult(null);
      if (!contract || !token) return;
      if (token.decimals === undefined) {
        setError("Token decimals could not be resolved; withdrawal disabled");
        return;
      }
      if (!contract.adminAddress) {
        setError("Contract has no admin address");
        return;
      }
      const normalized = roundDown(override ?? amount, token.decimals);
      const baseUnits = toBaseUnits(normalized, token.decimals);
      if (baseUnits <= 0n) {
        setError("Enter an amount above the token's minimum unit");
        return;
      }
      if (baseUnits > toBaseUnits(roundDown(token.balance, token.decimals), token.decimals)) {
        setError(`Amount exceeds the available balance (${token.balance})`);
        return;
      }
      const to = recipient.trim();
      // Base58 is case-sensitive; only EVM hex is normalized.
      const key = [
        isSolana ? token.address : token.address.toLowerCase(),
        baseUnits.toString(),
        isSolana ? to : to.toLowerCase(),
      ].join("|");
      let signature = cached?.key === key ? cached.signature : undefined;
      if (!signature) {
        try {
          signature = await RainSession.requireRainApi().fetchAdminSignature({
            chainId: contract.chainId,
            tokenAddress: isSolana ? token.address : token.address.toLowerCase(),
            amountBaseUnits: baseUnits.toString(),
            adminAddress: contract.adminAddress,
            recipientAddress: to,
          });
        } catch (caught) {
          throw friendlySignatureError(caught);
        }
        setCached({ key, signature });
      }
      await action({
        chainId: contract.chainId,
        addresses: {
          proxyAddress: contract.proxyAddress,
          controllerAddress: contract.controllerAddress,
          tokenAddress: token.address,
          recipientAddress: to,
          depositAddress: contract.depositAddress,
        },
        amount: fromBaseUnits(baseUnits, token.decimals),
        decimals: token.decimals,
        adminSignature: signature,
      });
    });

  return (
    <Card title={`Collateral withdraw · ${chain.displayName}`}>
      <Button busy={busy === "Withdraw.contract"} onClick={load}>
        {contract ? "Reload contract" : "Load collateral contract"}
      </Button>
      {contract && (
        <>
          <div className={styles.muted}>
            Proxy <Mono>{contract.proxyAddress}</Mono>
          </div>
          <Select
            label="Token"
            value={tokenAddress}
            options={contract.tokens.map((t) => ({
              value: t.address,
              label: t.label,
              disabled: t.decimals === undefined,
            }))}
            onChange={(next) => {
              setTokenAddress(next);
              invalidate();
            }}
          />
          <Field
            label="Amount"
            value={amount}
            onChange={(next) => {
              setAmount(next);
              invalidate();
            }}
          />
          <Field
            label="Recipient"
            value={recipient}
            onChange={(next) => {
              setRecipient(next);
              invalidate();
            }}
          />
          <div className={styles.row}>
            <Button
              variant="primary"
              disabled={!token || !amount}
              busy={busy === "Withdraw.execute"}
              onClick={() =>
                withSignature("Withdraw.execute", undefined, async (options) => {
                  const hash = await client.withdrawCollateral(options);
                  SampleLog.i("Withdraw.execute", `hash=${hash}`);
                  setResult({ kind: "hash", value: hash });
                  invalidate();
                })
              }
            >
              Withdraw
            </Button>
            <Button
              disabled={!token}
              busy={busy === "Withdraw.max"}
              onClick={() =>
                withSignature("Withdraw.max", token?.balance, async (options) => {
                  const hash = await client.withdrawCollateral(options);
                  setResult({ kind: "hash", value: hash });
                  invalidate();
                })
              }
            >
              Withdraw maximum
            </Button>
            <Button
              disabled={!token || !amount}
              busy={busy === "Withdraw.prepare"}
              onClick={() =>
                withSignature("Withdraw.prepare", undefined, async (options) => {
                  const prepared = await client.prepareWithdrawal(options);
                  setResult({
                    kind: "text",
                    value:
                      prepared.type === "evm"
                        ? `EVM transaction to ${prepared.parameters.to}, value ${prepared.parameters.value}, data ${prepared.parameters.data.slice(0, 26)}…`
                        : `Solana transaction, blockhash ${prepared.transfer.recentBlockhash}, creates recipient account: ${prepared.transfer.createsRecipientAccount}`,
                  });
                })
              }
            >
              Prepare only
            </Button>
            <Button
              disabled={!token || !amount}
              busy={busy === "Withdraw.estimate"}
              onClick={() =>
                withSignature("Withdraw.estimate", undefined, async (options) => {
                  const fee = await client.estimateWithdrawalFee(options);
                  setResult({
                    kind: "text",
                    value: `Estimated fee: ${fee} ${contractChain?.nativeSymbol ?? ""}`,
                  });
                })
              }
            >
              Estimate fee
            </Button>
          </div>
        </>
      )}
      {result?.kind === "hash" && (
        <Banner tone="success">
          Withdrawal sent.{" "}
          {contractChain ? (
            <a href={WalletChains.txUrl(contractChain, result.value)} target="_blank" rel="noreferrer">
              View on {contractChain.explorerName}
            </a>
          ) : (
            <Mono>{result.value}</Mono>
          )}
        </Banner>
      )}
      {result?.kind === "text" && <Banner tone="info">{result.value}</Banner>}
      <ErrorText error={error} />
    </Card>
  );
}

function friendlySignatureError(error: unknown): Error {
  if (error instanceof RainApiError && error.kind === "signatureNotReady") {
    return new Error(
      `Withdrawal signature is not ready yet${error.retryAfter ? `; retry in ${error.retryAfter}s` : ""}`,
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/active signature/i.test(message)) {
    return new Error(
      "A withdrawal signature is already active for this account. Wait for the previous withdrawal to settle, or its signature to expire.",
    );
  }
  return new Error(`Failed to get signature: ${message}`);
}
