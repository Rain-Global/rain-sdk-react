import { useRainWalletAuth } from "@rainxyz/react";
import type { RainWalletContact, RainWalletMaskedContact } from "@rainxyz/wallet";
import { useEffect, useState } from "react";
import { demoPasskeyDomain, RainSession, useSession } from "../../sdk/RainSession";
import { SampleLog } from "../../sdk/SampleLog";
import { Banner, Button, Card, ErrorText, Field, Segmented, styles } from "../../ui/components";
import { useAction } from "../../ui/useAction";

type ContactKind = "email" | "phone";

const TAG = "RainWallet";

function contactFor(kind: ContactKind, value: string): RainWalletContact {
  return kind === "email" ? { email: value } : { phone: value };
}

export function RainWalletCard() {
  const { rainWallet, sdk, rainApi } = useSession();
  const auth = useRainWalletAuth(rainWallet);
  const { busy, error, run } = useAction();
  const [kind, setKind] = useState<ContactKind>("email");
  const [contact, setContact] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [secondContact, setSecondContact] = useState<RainWalletMaskedContact | null>(null);
  const [secondCode, setSecondCode] = useState("");
  const [secondSent, setSecondSent] = useState(false);
  const [attachKind, setAttachKind] = useState<ContactKind>("email");
  const [attachContact, setAttachContact] = useState("");
  const [attachCode, setAttachCode] = useState("");
  const [attachSent, setAttachSent] = useState(false);
  const passkeysOn = demoPasskeyDomain() !== null;

  useEffect(() => {
    rainWallet.awaitSessionRestore().catch(() => undefined);
  }, [rainWallet]);

  const openWallet = () => run(`${TAG}.init`, () => RainSession.initializeRainWallet());

  const clearSecondCode = () => {
    setSecondContact(null);
    setSecondCode("");
    setSecondSent(false);
  };

  if (auth.state === "loading") return <Card title="Rain Wallet">Restoring session…</Card>;

  if (auth.state === "authenticated") {
    return (
      <Card title="Rain Wallet">
        <Banner tone="success">Signed in. The session is shared by every tab of this origin.</Banner>
        <div className={styles.row}>
          {!sdk && (
            <Button variant="primary" busy={busy === `${TAG}.init`} onClick={openWallet}>
              Open wallet
            </Button>
          )}
          <Button
            disabled={!passkeysOn}
            busy={busy === `${TAG}.addPasskey`}
            onClick={() => run(`${TAG}.addPasskey`, () => auth.addPasskey())}
          >
            Add passkey
          </Button>
          <Button
            variant="danger"
            busy={busy === `${TAG}.logout`}
            onClick={() =>
              run(`${TAG}.logout`, async () => {
                await auth.logout();
                RainSession.reset();
                setCodeSent(false);
                setCode("");
                clearSecondCode();
              })
            }
          >
            Log out
          </Button>
        </div>
        <h3 className={styles.muted}>Attach a contact (makes it a login method)</h3>
        <Segmented
          value={attachKind}
          options={[
            { value: "email", label: "Email" },
            { value: "phone", label: "Phone" },
          ]}
          onChange={setAttachKind}
        />
        <Field
          label={attachKind === "email" ? "Email" : "Phone (E.164)"}
          value={attachContact}
          onChange={setAttachContact}
        />
        <div className={styles.row}>
          <Button
            disabled={!attachContact}
            busy={busy === `${TAG}.attachSend`}
            onClick={() =>
              run(`${TAG}.attachSend`, async () => {
                await auth.sendContactVerificationCode(contactFor(attachKind, attachContact));
                setAttachSent(true);
                SampleLog.i(TAG, "contact verification code sent");
              })
            }
          >
            Send code
          </Button>
          {attachSent && (
            <>
              <Field label="Code" value={attachCode} onChange={setAttachCode} />
              <Button
                disabled={!attachCode}
                busy={busy === `${TAG}.attachConfirm`}
                onClick={() =>
                  run(`${TAG}.attachConfirm`, async () => {
                    await auth.confirmContactVerification(attachCode);
                    setAttachSent(false);
                    setAttachCode("");
                    SampleLog.i(TAG, "contact attached");
                  })
                }
              >
                Confirm
              </Button>
            </>
          )}
        </div>
        <ErrorText error={error} />
      </Card>
    );
  }

  return (
    <Card title="Rain Wallet">
      <p className={styles.muted}>
        One flow for signup and login. New accounts get one seed with an Ethereum and a Solana account.
      </p>
      {!rainApi && (
        <Banner tone="info">
          Login codes and passkey signup need a sandbox Api-Key in the Rain API card below. In a real app your
          backend mints the wallet auth tokens.
        </Banner>
      )}
      <Segmented
        value={kind}
        options={[
          { value: "email", label: "Email" },
          { value: "phone", label: "Phone" },
        ]}
        onChange={(next) => {
          setKind(next);
          setCodeSent(false);
          clearSecondCode();
        }}
      />
      <Field
        label={kind === "email" ? "Email" : "Phone (E.164, e.g. +15551234567)"}
        value={contact}
        onChange={setContact}
        type={kind === "email" ? "email" : "tel"}
      />
      <div className={styles.row}>
        <Button
          disabled={!contact}
          busy={busy === `${TAG}.send`}
          onClick={() =>
            run(`${TAG}.send`, async () => {
              await auth.sendLoginCode(contactFor(kind, contact));
              setCodeSent(true);
              clearSecondCode();
              SampleLog.i(TAG, `login code sent by ${kind}`);
            })
          }
        >
          {codeSent ? "Resend code" : "Send code"}
        </Button>
      </div>
      {codeSent && !secondContact && (
        <div className={styles.row}>
          <Field label="Code" value={code} onChange={setCode} />
          <Button
            variant="primary"
            disabled={!code}
            busy={busy === `${TAG}.confirm`}
            onClick={() =>
              run(`${TAG}.confirm`, async () => {
                const outcome = await auth.confirmLoginCode(code);
                setCode("");
                if (outcome.type === "secondCodeRequired") {
                  setSecondContact(outcome.contact);
                  SampleLog.i(TAG, `second code required by ${outcome.contact.type}`);
                  return;
                }
                await RainSession.initializeRainWallet();
              })
            }
          >
            Confirm
          </Button>
        </div>
      )}
      {secondContact && (
        <>
          <Banner tone="info">
            This account needs a second code, sent by {secondContact.type === "email" ? "email" : "SMS"} to{" "}
            {secondContact.masked}.
          </Banner>
          <div className={styles.row}>
            <Button
              busy={busy === `${TAG}.secondSend`}
              onClick={() =>
                run(`${TAG}.secondSend`, async () => {
                  await auth.sendSecondLoginCode();
                  setSecondSent(true);
                  SampleLog.i(TAG, `second code sent by ${secondContact.type}`);
                })
              }
            >
              {secondSent ? "Resend second code" : "Send second code"}
            </Button>
          </div>
          {secondSent && (
            <div className={styles.row}>
              <Field label="Second code" value={secondCode} onChange={setSecondCode} />
              <Button
                variant="primary"
                disabled={!secondCode}
                busy={busy === `${TAG}.secondConfirm`}
                onClick={() =>
                  run(`${TAG}.secondConfirm`, async () => {
                    await auth.confirmSecondLoginCode(secondCode);
                    clearSecondCode();
                    await RainSession.initializeRainWallet();
                  })
                }
              >
                Confirm
              </Button>
            </div>
          )}
        </>
      )}
      <h3 className={styles.muted}>Passkeys</h3>
      {!passkeysOn && (
        <Banner tone="info">Passkeys are off on this host. Serve the demo from localhost to try them.</Banner>
      )}
      <div className={styles.row}>
        <Button
          disabled={!passkeysOn}
          busy={busy === `${TAG}.passkeyLogin`}
          onClick={() =>
            run(`${TAG}.passkeyLogin`, async () => {
              await auth.loginWithPasskey();
              await RainSession.initializeRainWallet();
            })
          }
        >
          Sign in with passkey
        </Button>
        <Button
          disabled={!passkeysOn}
          busy={busy === `${TAG}.passkeySignup`}
          onClick={() =>
            run(`${TAG}.passkeySignup`, async () => {
              await auth.signUpWithPasskey();
              await RainSession.initializeRainWallet();
            })
          }
        >
          Create account with passkey
        </Button>
      </div>
      <p className={styles.muted}>
        Returning users should sign in, not create an account: accounts never merge.
      </p>
      <ErrorText error={error} />
    </Card>
  );
}
