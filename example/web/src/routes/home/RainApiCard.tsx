import { useState } from "react";
import { RainSession, useSession } from "../../sdk/RainSession";
import { ApiKeyWarning, Button, Card, Field, styles } from "../../ui/components";

/** The Rain API credentials, held in memory only: never stored, never logged, gone on reload. */
export function RainApiCard() {
  const { rainApi } = useSession();
  const [apiKey, setApiKey] = useState("");
  const [userId, setUserId] = useState("");

  return (
    <Card title="Rain API (wallet auth tokens, withdrawals)">
      <ApiKeyWarning />
      <p className={styles.muted}>
        The Rain wallet's login codes and passkey signup need wallet auth tokens, which the demo mints here
        with the Api-Key (it needs embedded-wallets write). Withdrawals also need the user id.
      </p>
      <Field label="Api-Key" type="password" value={apiKey} onChange={setApiKey} />
      <Field label="User id" value={userId} onChange={setUserId} />
      <div className={styles.row}>
        <Button disabled={!apiKey} onClick={() => RainSession.configureRainApi(apiKey, userId)}>
          {rainApi ? "Replace" : "Save in memory"}
        </Button>
        {rainApi && (
          <Button
            variant="danger"
            onClick={() => {
              RainSession.configureRainApi("", "");
              setApiKey("");
              setUserId("");
            }}
          >
            Clear
          </Button>
        )}
        <span className={styles.muted}>{rainApi ? "Configured" : "Not configured"}</span>
      </div>
    </Card>
  );
}
