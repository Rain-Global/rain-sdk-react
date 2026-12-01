import type { RainClient, RainTokenAllowance } from "@rainxyz/core";
import { useAuthPullChains } from "@rainxyz/react";
import { useState } from "react";
import { RainSession } from "../sdk/RainSession";
import { SampleEnvironment } from "../sdk/SampleEnvironment";
import { SampleLog } from "../sdk/SampleLog";
import { type WalletChain, WalletChains } from "../sdk/WalletChain";
import { Banner, Button, Card, ErrorText, Field, Mono, styles } from "../ui/components";
import { useAction } from "../ui/useAction";
import { RequireClient } from "./RequireClient";

export function AuthPullRoute() {
  return (
    <RequireClient>
      {({ client, session }) => (
        <AuthPull key={session.chain.chainId} client={client} chain={session.chain} />
      )}
    </RequireClient>
  );
}

function describeAllowance(allowance: RainTokenAllowance): string {
  if (allowance.isUnlimited) return "Unlimited";
  if (allowance.isZero) return "None";
  return allowance.formatted;
}

function AuthPull({ client, chain }: { client: RainClient; chain: WalletChain }) {
  const enabledChains = useAuthPullChains();
  const tokenAddress = SampleEnvironment.authPullConfig().tokenAddresses[chain.chainId] ?? "";
  const [spender, setSpender] = useState("");
  const [amount, setAmount] = useState("");
  const [allowance, setAllowance] = useState<RainTokenAllowance | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  if (!enabledChains.has(chain.chainId)) {
    const available = WalletChains.selectable
      .filter((c) => enabledChains.has(c.chainId))
      .map((c) => c.displayName);
    return (
      <Banner tone="info">
        Auth Pull is not enabled on {chain.displayName}. Pick one of:{" "}
        {available.join(", ") || "none configured"}.
      </Banner>
    );
  }

  const base = { chainId: chain.chainId, contractAddress: tokenAddress, spender: spender.trim() };
  const approval = { ...base, amount: amount.trim() || undefined };
  const noSpender = !base.spender;

  const approve = (label: string, options: typeof approval) =>
    run(label, async () => {
      setNote(null);
      const { transactionHash } = await client.approveTokenAllowance(options);
      SampleLog.i(label, `approval hash=${transactionHash}`);
      setNote(`Approval sent (${transactionHash}). Waiting for it to be mined…`);
      const confirmed = await client.confirmTokenAllowance({ ...options, transactionHash });
      setAllowance(confirmed);
      setNote(`Confirmed: ${describeAllowance(confirmed)}`);
    });

  return (
    <Card title={`Auth Pull · ${chain.displayName}`}>
      <p className={styles.muted}>
        Lets your collateral contract pull USDC from this wallet when a card authorization needs it.
      </p>
      <div className={styles.muted}>
        Token (USDC) <Mono>{tokenAddress}</Mono>
      </div>
      <Field label="Collateral contract (spender)" value={spender} onChange={setSpender} />
      <Button
        busy={busy === "AuthPull.contract"}
        onClick={() =>
          run("AuthPull.contract", async () => {
            const contract = await RainSession.fetchCollateralContract(chain);
            if (contract?.chainId !== chain.chainId) {
              throw new Error(`No collateral contract on ${chain.displayName}`);
            }
            setSpender(contract.proxyAddress);
          })
        }
      >
        Load collateral contract
      </Button>
      <Field label="Amount (blank = unlimited)" value={amount} onChange={setAmount} />
      <div className={styles.row}>
        <Button
          disabled={noSpender}
          busy={busy === "AuthPull.read"}
          onClick={() =>
            run("AuthPull.read", async () => {
              const current = await client.getTokenAllowance(base);
              setAllowance(current);
            })
          }
        >
          Read allowance
        </Button>
        <Button
          disabled={noSpender}
          busy={busy === "AuthPull.estimate"}
          onClick={() =>
            run("AuthPull.estimate", async () => {
              const fee = await client.estimateApprovalFee(approval);
              setNote(`Estimated approval fee: ${fee} ${chain.nativeSymbol}`);
            })
          }
        >
          Estimate fee
        </Button>
        <Button
          variant="primary"
          disabled={noSpender}
          busy={busy === "AuthPull.approve"}
          onClick={() => approve("AuthPull.approve", approval)}
        >
          Approve
        </Button>
        <Button
          variant="danger"
          disabled={noSpender}
          busy={busy === "AuthPull.revoke"}
          onClick={() => approve("AuthPull.revoke", { ...base, amount: "0" })}
        >
          Revoke
        </Button>
      </div>
      {allowance && (
        <Banner tone="info">
          Allowance: <strong>{describeAllowance(allowance)}</strong>
        </Banner>
      )}
      {note && <p className={styles.muted}>{note}</p>}
      <ErrorText error={error} />
    </Card>
  );
}
