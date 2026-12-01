import type { InitOtpResult } from "@turnkey/core";
import { useState } from "react";
import { RainSession, useSession } from "../../sdk/RainSession";
import { TurnkeyAuthSample } from "../../sdk/TurnkeyAuthSample";
import { Banner, Button, Card, ErrorText, Field, styles } from "../../ui/components";
import { useAction } from "../../ui/useAction";

const TAG = "Turnkey";

export function TurnkeyCard() {
  const { sdk } = useSession();
  const { busy, error, run } = useAction();
  const [organizationId, setOrganizationId] = useState("");
  const [authProxyConfigId, setAuthProxyConfigId] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [challenge, setChallenge] = useState<InitOtpResult | null>(null);

  const initialize = async () => {
    const client = await TurnkeyAuthSample.configure(organizationId.trim(), authProxyConfigId.trim());
    await RainSession.initializeTurnkey(client);
  };

  if (sdk) {
    return (
      <Card title="Turnkey (bring your own)">
        <Banner tone="success">Logged in through your own Turnkey organization.</Banner>
        <Button
          variant="danger"
          busy={busy === `${TAG}.logout`}
          onClick={() =>
            run(`${TAG}.logout`, async () => {
              RainSession.reset();
              await TurnkeyAuthSample.logout();
              setChallenge(null);
            })
          }
        >
          Log out
        </Button>
        <ErrorText error={error} />
      </Card>
    );
  }

  const configured = organizationId.trim() && authProxyConfigId.trim();
  return (
    <Card title="Turnkey (bring your own)">
      <p className={styles.muted}>Your organization's ids. Switching organizations needs a page reload.</p>
      <Field label="Organization id" value={organizationId} onChange={setOrganizationId} />
      <Field label="Auth proxy config id" value={authProxyConfigId} onChange={setAuthProxyConfigId} />
      <div className={styles.row}>
        <Button
          disabled={!configured}
          busy={busy === `${TAG}.restore`}
          onClick={() =>
            run(`${TAG}.restore`, async () => {
              await TurnkeyAuthSample.configure(organizationId.trim(), authProxyConfigId.trim());
              if (!(await TurnkeyAuthSample.hasActiveSession())) throw new Error("No active Turnkey session");
              await initialize();
            })
          }
        >
          Use existing session
        </Button>
      </div>
      <Field label="Email" type="email" value={email} onChange={setEmail} />
      <Button
        disabled={!configured || !email}
        busy={busy === `${TAG}.send`}
        onClick={() =>
          run(`${TAG}.send`, async () => {
            await TurnkeyAuthSample.configure(organizationId.trim(), authProxyConfigId.trim());
            setChallenge(await TurnkeyAuthSample.sendEmailOtp(email));
          })
        }
      >
        Send code
      </Button>
      {challenge && (
        <div className={styles.row}>
          <Field label="Code" value={code} onChange={setCode} />
          <Button
            variant="primary"
            disabled={!code}
            busy={busy === `${TAG}.verify`}
            onClick={() =>
              run(`${TAG}.verify`, async () => {
                await TurnkeyAuthSample.verifyEmailOtp(code, email, challenge);
                setCode("");
                await initialize();
              })
            }
          >
            Confirm
          </Button>
        </div>
      )}
      <ErrorText error={error} />
    </Card>
  );
}
