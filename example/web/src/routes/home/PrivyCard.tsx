import { useState } from "react";
import { PrivyLogin } from "../../sdk/PrivyAuthSample";
import { RainSession, useSession } from "../../sdk/RainSession";
import { Button, Card, Field, styles } from "../../ui/components";

export function PrivyCard() {
  const { privyApp } = useSession();
  const [appId, setAppId] = useState("");
  const [clientId, setClientId] = useState("");

  return (
    <Card title="Privy">
      {privyApp ? (
        <PrivyLogin />
      ) : (
        <>
          <p className={styles.muted}>Your Privy app's ids, from the Privy dashboard.</p>
          <Field label="App id" value={appId} onChange={setAppId} />
          <Field label="Client id (optional)" value={clientId} onChange={setClientId} />
          <Button
            variant="primary"
            disabled={!appId.trim()}
            onClick={() => RainSession.setPrivyApp(appId.trim(), clientId.trim() || undefined)}
          >
            Continue
          </Button>
        </>
      )}
    </Card>
  );
}
