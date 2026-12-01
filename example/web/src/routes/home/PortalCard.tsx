import { useState } from "react";
import { RainSession, useSession } from "../../sdk/RainSession";
import { SampleLog } from "../../sdk/SampleLog";
import { Banner, Button, Card, ErrorText, Field, styles } from "../../ui/components";
import { useAction } from "../../ui/useAction";

const TAG = "Portal";

/** The `Portal` methods the demo uses beyond Rain's slice; the instance is the full `@portal-hq/web` client. */
interface PortalWalletSetup {
  createWallet(): Promise<string>;
  getEip155Address(): Promise<string>;
}

export function PortalCard() {
  const { sdk, handle, portal } = useSession();
  const { busy, error, run } = useAction();
  const [token, setToken] = useState("");
  const [newToken, setNewToken] = useState("");

  if (sdk && handle?.mode === "portal") {
    const provider = handle.provider;
    return (
      <Card title="Portal">
        <Banner tone="success">Portal client ready.</Banner>
        <div className={styles.row}>
          <Button
            disabled={!portal}
            busy={busy === `${TAG}.wallet`}
            onClick={() =>
              run(`${TAG}.wallet`, async () => {
                const setup = portal as unknown as PortalWalletSetup;
                if (await setup.getEip155Address()) {
                  SampleLog.i(TAG, "wallet already exists for this client");
                  return;
                }
                SampleLog.i(TAG, `created wallet ${await setup.createWallet()}`);
              })
            }
          >
            Ensure wallet
          </Button>
          <Button variant="danger" onClick={() => RainSession.reset()}>
            Disconnect
          </Button>
        </div>
        <Field label="New session token" type="password" value={newToken} onChange={setNewToken} />
        <Button
          disabled={!newToken}
          busy={busy === `${TAG}.update`}
          onClick={() =>
            run(`${TAG}.update`, async () => {
              await provider.updateSessionToken(newToken.trim());
              setNewToken("");
              SampleLog.i(TAG, "session token updated");
            })
          }
        >
          Install token
        </Button>
        <ErrorText error={error} />
      </Card>
    );
  }

  return (
    <Card title="Portal">
      <p className={styles.muted}>
        A newly provisioned Portal client has no wallet: initialize, then press Ensure wallet.
      </p>
      <Field label="Client Session Token" type="password" value={token} onChange={setToken} />
      <Button
        variant="primary"
        disabled={!token}
        busy={busy === `${TAG}.init`}
        onClick={() => run(`${TAG}.init`, () => RainSession.initializePortal({ sessionToken: token.trim() }))}
      >
        Initialize
      </Button>
      <ErrorText error={error} />
    </Card>
  );
}
