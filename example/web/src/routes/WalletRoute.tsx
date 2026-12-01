import type { RainClient } from "@rainxyz/core";
import { useQuery } from "@tanstack/react-query";
import { errorMessage } from "../sdk/SampleLog";
import { type WalletChain, WalletChains } from "../sdk/WalletChain";
import { Banner, Button, Card, Mono, styles } from "../ui/components";
import { RequireClient } from "./RequireClient";

export function WalletRoute() {
  return (
    <RequireClient>
      {({ client, session }) => (
        <WalletInfo client={client} chain={session.chain} mode={session.handle?.mode} />
      )}
    </RequireClient>
  );
}

function WalletInfo({
  client,
  chain,
  mode,
}: {
  client: RainClient;
  chain: WalletChain;
  mode: string | undefined;
}) {
  const address = useQuery({
    queryKey: ["address", mode, chain.chainId],
    queryFn: () => client.getWalletAddress(chain.chainId),
  });
  const qr = useQuery({
    queryKey: ["qr", mode, chain.chainId, address.data],
    queryFn: () => client.generateAddressQRCode({ address: address.data, format: "dataUrl", dimension: 220 }),
    enabled: !!address.data,
  });

  return (
    <Card title={`Wallet · ${chain.displayName}`}>
      {address.isPending && <p className={styles.muted}>Loading address…</p>}
      {address.error && <Banner tone="error">{errorMessage(address.error)}</Banner>}
      {address.data && (
        <>
          <Mono>{address.data}</Mono>
          {qr.data && <img src={qr.data} alt={`QR code for ${address.data}`} width={220} height={220} />}
          <div className={styles.row}>
            <Button onClick={() => navigator.clipboard.writeText(address.data)}>Copy address</Button>
            <a
              className={styles.button}
              href={WalletChains.addressUrl(chain, address.data)}
              target="_blank"
              rel="noreferrer"
            >
              View on {chain.explorerName}
            </a>
          </div>
          <p className={styles.muted}>Capabilities: {[...client.capabilities].join(", ") || "none"}</p>
        </>
      )}
    </Card>
  );
}
