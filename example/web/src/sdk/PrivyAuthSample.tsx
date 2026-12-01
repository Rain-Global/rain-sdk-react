import {
  PrivyProvider as PrivyAuthProvider,
  useCreateWallet,
  useLoginWithEmail,
  usePrivy,
  useWallets,
} from "@privy-io/react-auth";
import {
  useCreateWallet as useCreateSolanaWallet,
  useWallets as useSolanaWallets,
} from "@privy-io/react-auth/solana";
import { type ReactNode, useState } from "react";
import { Banner, Button, ErrorText, Field, styles } from "../ui/components";
import { useAction } from "../ui/useAction";
import { RainSession, useSession } from "./RainSession";
import { SampleLog } from "./SampleLog";

/*
 * Privy login is the host's code: Privy's React SDK owns auth and the embedded wallets, and the host
 * hands Rain the wallet objects. Rain never sees Privy credentials.
 */

const TAG = "Privy";

export function PrivyAuthBoundary({ children }: { children: ReactNode }) {
  const { privyApp } = useSession();
  if (!privyApp) return <>{children}</>;
  return (
    <PrivyAuthProvider
      appId={privyApp.appId}
      {...(privyApp.clientId ? { clientId: privyApp.clientId } : {})}
      config={{ embeddedWallets: { ethereum: { createOnLogin: "off" }, solana: { createOnLogin: "off" } } }}
    >
      {children}
    </PrivyAuthProvider>
  );
}

/** Email-code login and embedded wallet setup. Render inside {@link PrivyAuthBoundary}. */
export function PrivyLogin() {
  const { ready, authenticated, logout } = usePrivy();
  const { sendCode, loginWithCode } = useLoginWithEmail();
  const { wallets } = useWallets();
  const { wallets: solanaWallets } = useSolanaWallets();
  const { createWallet } = useCreateWallet();
  const { createWallet: createSolanaWallet } = useCreateSolanaWallet();
  const { sdk } = useSession();
  const { busy, error, run } = useAction();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);

  if (!ready) return <p className={styles.muted}>Loading Privy…</p>;

  if (!authenticated) {
    return (
      <>
        <Field label="Email" type="email" value={email} onChange={setEmail} />
        <Button
          disabled={!email}
          busy={busy === `${TAG}.send`}
          onClick={() =>
            run(`${TAG}.send`, async () => {
              await sendCode({ email: email.trim() });
              setCodeSent(true);
            })
          }
        >
          Send code
        </Button>
        {codeSent && (
          <div className={styles.row}>
            <Field label="Code" value={code} onChange={setCode} />
            <Button
              variant="primary"
              disabled={!code}
              busy={busy === `${TAG}.verify`}
              onClick={() => run(`${TAG}.verify`, () => loginWithCode({ code: code.trim() }))}
            >
              Confirm
            </Button>
          </div>
        )}
        <ErrorText error={error} />
      </>
    );
  }

  const ethereumWallet = wallets.find((wallet) => wallet.walletClientType === "privy");
  const solanaWallet = solanaWallets[0];

  return (
    <>
      <Banner tone="success">Logged in to Privy.</Banner>
      <div className={styles.row}>
        {!ethereumWallet && (
          <Button
            busy={busy === `${TAG}.eth`}
            onClick={() =>
              run(`${TAG}.eth`, async () => {
                await createWallet();
                SampleLog.i(TAG, "created Ethereum wallet");
              })
            }
          >
            Create Ethereum wallet
          </Button>
        )}
        {!solanaWallet && (
          <Button
            busy={busy === `${TAG}.sol`}
            onClick={() =>
              run(`${TAG}.sol`, async () => {
                await createSolanaWallet();
                SampleLog.i(TAG, "created Solana wallet");
              })
            }
          >
            Create Solana wallet
          </Button>
        )}
        {!sdk && ethereumWallet && (
          <Button
            variant="primary"
            busy={busy === `${TAG}.init`}
            onClick={() =>
              run(`${TAG}.init`, () => RainSession.initializePrivy({ ethereumWallet, solanaWallet }))
            }
          >
            Initialize
          </Button>
        )}
        <Button
          variant="danger"
          busy={busy === `${TAG}.logout`}
          onClick={() =>
            run(`${TAG}.logout`, async () => {
              RainSession.reset();
              await logout();
              setCodeSent(false);
            })
          }
        >
          Log out
        </Button>
      </div>
      <ErrorText error={error} />
    </>
  );
}
