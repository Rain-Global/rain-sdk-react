import type { RainClient } from "@rainxyz/core";
import { useQuery } from "@tanstack/react-query";
import { errorMessage } from "../sdk/SampleLog";
import { type WalletChain, WalletChains } from "../sdk/WalletChain";
import { Banner, Button, Card, Mono, styles } from "../ui/components";
import { RequireClient } from "./RequireClient";

export function HistoryRoute() {
  return (
    <RequireClient>
      {({ client, session }) => <History client={client} chain={session.chain} mode={session.handle?.mode} />}
    </RequireClient>
  );
}

function History({
  client,
  chain,
  mode,
}: {
  client: RainClient;
  chain: WalletChain;
  mode: string | undefined;
}) {
  const history = useQuery({
    queryKey: ["history", mode, chain.chainId],
    queryFn: () => client.getTransactions({ chainId: chain.chainId, limit: 25, order: "desc" }),
  });

  return (
    <Card title={`History · ${chain.displayName}`}>
      {history.isPending && <p className={styles.muted}>Loading…</p>}
      {history.error && <Banner tone="error">{errorMessage(history.error)}</Banner>}
      {history.data?.length === 0 && (
        <p className={styles.muted}>No transactions. Some providers (Privy) have no history source.</p>
      )}
      {history.data && history.data.length > 0 && (
        <ul className={styles.list}>
          {history.data.map((tx) => (
            <li key={[tx.hash, tx.uniqueId, tx.tokenAddress, tx.to, tx.rawValue].join(":")}>
              <div>
                <strong>
                  {tx.value ?? tx.rawValue ?? "?"} {tx.asset ?? ""}
                </strong>{" "}
                <span className={styles.muted}>
                  {tx.category ?? ""} {tx.timestamp ? new Date(tx.timestamp).toLocaleString() : ""}
                </span>
              </div>
              <a href={WalletChains.txUrl(chain, tx.hash)} target="_blank" rel="noreferrer">
                <Mono>{tx.hash}</Mono>
              </a>
            </li>
          ))}
        </ul>
      )}
      <Button onClick={() => history.refetch()}>Refresh</Button>
    </Card>
  );
}
