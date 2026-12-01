import type { RainClient } from "@rainxyz/core";
import { useState } from "react";
import { SampleLog } from "../sdk/SampleLog";
import { type WalletChain, WalletChains } from "../sdk/WalletChain";
import { Banner, Button, Card, ErrorText, Field, Segmented, styles } from "../ui/components";
import { useAction } from "../ui/useAction";
import { RequireClient } from "./RequireClient";

export function SendRoute() {
  return (
    <RequireClient>
      {({ client, session }) => (
        <SendTokens key={session.chain.chainId} client={client} chain={session.chain} />
      )}
    </RequireClient>
  );
}

type Asset = "native" | "token";

function SendTokens({ client, chain }: { client: RainClient; chain: WalletChain }) {
  const [asset, setAsset] = useState<Asset>("token");
  const [tokenAddress, setTokenAddress] = useState(chain.defaultTokenAddress);
  const [recipient, setRecipient] = useState(chain.defaultRecipient);
  const [amount, setAmount] = useState("");
  const [hash, setHash] = useState<string | null>(null);
  const { busy, error, setError, run } = useAction();

  const send = () =>
    run("Send", async () => {
      setHash(null);
      if (!WalletChains.isValidAddress(chain, recipient.trim())) {
        setError("Enter a valid recipient address");
        return;
      }
      const to = recipient.trim();
      const result =
        asset === "native"
          ? await client.sendNative({ chainId: chain.chainId, to, amount: amount.trim() })
          : await client.sendToken({
              chainId: chain.chainId,
              contractAddress: tokenAddress.trim(),
              to,
              amount: amount.trim(),
            });
      SampleLog.i("Send", `sent ${asset} hash=${result.transactionHash}`);
      setHash(result.transactionHash);
    });

  return (
    <Card title={`Send · ${chain.displayName}`}>
      <Segmented
        value={asset}
        options={[
          { value: "native", label: chain.nativeSymbol },
          { value: "token", label: chain.isSolana ? "SPL token" : "ERC-20 token" },
        ]}
        onChange={setAsset}
      />
      {asset === "token" && (
        <Field
          label={chain.isSolana ? "Token mint address" : "Token contract address"}
          value={tokenAddress}
          onChange={setTokenAddress}
        />
      )}
      <Field label="Recipient" value={recipient} onChange={setRecipient} />
      <Field label="Amount" value={amount} onChange={setAmount} placeholder="0.01" />
      {chain.isSolana && asset === "token" && (
        <p className={styles.muted}>An SPL transfer creates the recipient's token account at your expense.</p>
      )}
      <Button variant="primary" disabled={!amount || !recipient} busy={busy === "Send"} onClick={send}>
        Send
      </Button>
      {hash && (
        <Banner tone="success">
          Sent.{" "}
          <a href={WalletChains.txUrl(chain, hash)} target="_blank" rel="noreferrer">
            View on {chain.explorerName}
          </a>
        </Banner>
      )}
      <ErrorText error={error} />
    </Card>
  );
}
