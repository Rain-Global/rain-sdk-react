import { Link } from "react-router";
import { type ProviderMode, RainSession, useSession } from "../../sdk/RainSession";
import { SampleEnvironment } from "../../sdk/SampleEnvironment";
import { SampleLog, useSampleLog } from "../../sdk/SampleLog";
import { WalletChains } from "../../sdk/WalletChain";
import { Banner, Button, Card, Segmented, Select, styles } from "../../ui/components";
import { useAction } from "../../ui/useAction";
import { ExportKeysCard } from "./ExportKeysCard";
import { PortalCard } from "./PortalCard";
import { PrivyCard } from "./PrivyCard";
import { RainApiCard } from "./RainApiCard";
import { RainWalletCard } from "./RainWalletCard";
import { SessionCard } from "./SessionCard";
import { TurnkeyCard } from "./TurnkeyCard";

const MODES: readonly { value: ProviderMode; label: string }[] = [
  { value: "portal", label: "Portal" },
  { value: "turnkey", label: "Turnkey" },
  { value: "privy", label: "Privy" },
  { value: "rain", label: "Rain Wallet" },
];

const FEATURES = [
  { to: "/wallet", label: "Wallet info" },
  { to: "/balances", label: "Balances" },
  { to: "/send", label: "Send tokens" },
  { to: "/withdraw", label: "Collateral withdraw" },
  { to: "/auth-pull", label: "Auth Pull" },
  { to: "/history", label: "Transaction history" },
] as const;

export function HomeRoute() {
  const session = useSession();
  const { mode, sdk, handle, chain } = session;
  const { busy, run } = useAction();

  return (
    <>
      <Banner tone="info">
        <strong>{SampleEnvironment.displayName}</strong> · Rain API {SampleEnvironment.rainApiBaseUrl}
        <br />
        <span className={styles.muted}>{SampleEnvironment.productionDisabledReason}</span>
      </Banner>

      <Card title="Provider">
        <Segmented
          value={mode}
          options={MODES}
          onChange={(next) => RainSession.setMode(next)}
          disabled={!!sdk}
        />
        {sdk && <p className={styles.muted}>Clear the session to switch providers.</p>}
      </Card>

      {mode === "rain" && <RainWalletCard />}
      {mode === "turnkey" && <TurnkeyCard />}
      {mode === "portal" && <PortalCard />}
      {mode === "privy" && <PrivyCard />}

      {handle && <SessionCard handle={handle} />}

      <Card title="Network">
        <Select
          label="Chain"
          value={chain.key}
          options={WalletChains.selectable.map((c) => ({
            value: c.key,
            label: c.displayName,
            disabled: mode === "portal" && c.isSolana,
          }))}
          onChange={(key) => {
            const next = WalletChains.selectable.find((c) => c.key === key);
            if (next) RainSession.setChain(next);
          }}
        />
        <div className={styles.grid}>
          {FEATURES.map((feature) => (
            <Link
              key={feature.to}
              to={feature.to}
              className={styles.button}
              aria-disabled={!sdk}
              onClick={(event) => {
                if (!sdk) event.preventDefault();
              }}
            >
              {feature.label}
            </Link>
          ))}
        </div>
      </Card>

      {(handle?.mode === "rain" || handle?.mode === "turnkey") && <ExportKeysCard handle={handle} />}

      <RainApiCard />

      {sdk && (
        <Button
          variant="danger"
          busy={busy === "Session.clear"}
          onClick={() =>
            run("Session.clear", async () => {
              RainSession.reset();
            })
          }
        >
          Clear session
        </Button>
      )}

      <StatusLog />
    </>
  );
}

function StatusLog() {
  const entries = useSampleLog();
  return (
    <Card title="Status log">
      <div className={styles.row}>
        <Button onClick={() => SampleLog.clear()}>Clear log</Button>
      </div>
      <ul className={`${styles.list} ${styles.log}`}>
        {entries.map((entry) => (
          <li key={entry.id} className={styles.mono}>
            {entry.at.toLocaleTimeString()} {entry.level.toUpperCase()} [{entry.tag}] {entry.message}
          </li>
        ))}
      </ul>
    </Card>
  );
}
