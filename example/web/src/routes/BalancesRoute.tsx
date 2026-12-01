import { type Balance, type RainClient, Token } from "@rainxyz/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { errorMessage } from "../sdk/SampleLog";
import type { WalletChain } from "../sdk/WalletChain";
import { Banner, Button, Card, ErrorText, Field, Mono, styles } from "../ui/components";
import { useAction } from "../ui/useAction";
import { RequireClient } from "./RequireClient";

export function BalancesRoute() {
  return (
    <RequireClient>
      {({ client, session }) => (
        <Balances client={client} chain={session.chain} mode={session.handle?.mode} />
      )}
    </RequireClient>
  );
}

function BalanceList({ balances }: { balances: readonly Balance[] }) {
  if (balances.length === 0) return <p className={styles.muted}>No balances.</p>;
  return (
    <ul className={styles.list}>
      {balances.map((balance) => (
        <li
          key={`${balance.chainId}:${balance.token.type === "contract" ? balance.token.address : "native"}`}
        >
          <strong>
            {balance.formatted} {balance.symbol ?? ""}
          </strong>{" "}
          <span className={styles.muted}>{balance.name ?? ""}</span>
          {balance.token.type === "contract" && (
            <div>
              <Mono>{balance.token.address}</Mono>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function Balances({
  client,
  chain,
  mode,
}: {
  client: RainClient;
  chain: WalletChain;
  mode: string | undefined;
}) {
  const balances = useQuery({
    queryKey: ["balances", mode, chain.chainId],
    queryFn: () => client.getTokenBalances(chain.chainId),
  });
  const [tokenAddress, setTokenAddress] = useState(chain.defaultTokenAddress);
  const [single, setSingle] = useState<Balance | null>(null);
  const [all, setAll] = useState<Balance[] | null>(null);
  const { busy, error, run } = useAction();

  return (
    <>
      <Card title={`Balances · ${chain.displayName}`}>
        {balances.isPending && <p className={styles.muted}>Loading…</p>}
        {balances.error && <Banner tone="error">{errorMessage(balances.error)}</Banner>}
        {balances.data && <BalanceList balances={balances.data} />}
        <Button onClick={() => balances.refetch()}>Refresh</Button>
      </Card>
      <Card title={`One ${chain.isSolana ? "SPL" : "ERC-20"} token`}>
        <Field
          label={chain.isSolana ? "Token mint address" : "Token contract address"}
          value={tokenAddress}
          onChange={setTokenAddress}
        />
        <Button
          disabled={!tokenAddress}
          busy={busy === "Balances.token"}
          onClick={() =>
            run("Balances.token", async () => {
              setSingle(await client.getBalance(chain.chainId, Token.contract(tokenAddress.trim())));
            })
          }
        >
          Read balance
        </Button>
        {single && <BalanceList balances={[single]} />}
      </Card>
      <Card title="Every configured chain">
        <Button
          busy={busy === "Balances.all"}
          onClick={() => run("Balances.all", async () => setAll(await client.getAllBalances()))}
        >
          Load all balances
        </Button>
        {all && <BalanceList balances={all} />}
      </Card>
      <ErrorText error={error} />
    </>
  );
}
