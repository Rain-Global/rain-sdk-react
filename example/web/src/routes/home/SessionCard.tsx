import type { ProviderSessionState } from "@rainxyz/core";
import { type SessionStateSource, useSessionState } from "@rainxyz/react";
import type { ProviderHandle } from "../../sdk/RainSession";
import { SampleLog } from "../../sdk/SampleLog";
import { Banner, Button, Card, ErrorText, styles } from "../../ui/components";
import { useAction } from "../../ui/useAction";

type AnySessionState = ProviderSessionState | string;

function describe(state: AnySessionState): { status: string; expires?: string } {
  if (typeof state === "string") return { status: state };
  return state.status === "active"
    ? { status: "active", expires: new Date(state.expiresAtEpochSeconds * 1000).toLocaleString() }
    : { status: state.status };
}

const DEAD = new Set(["expired", "unauthenticated"]);

export function SessionCard({ handle }: { handle: ProviderHandle }) {
  const state = useSessionState(handle.provider as SessionStateSource<AnySessionState>);
  const { busy, error, run } = useAction();
  const { status, expires } = describe(state);

  return (
    <Card title="Session">
      <div className={styles.row}>
        <span>
          {handle.mode} · <strong>{status}</strong>
        </span>
        {expires && <span className={styles.muted}>expires {expires}</span>}
      </div>
      {DEAD.has(status) && (
        <Banner tone="warning">The session is dead. Log in again to keep using the wallet.</Banner>
      )}
      <Button
        busy={busy === "Session.refresh"}
        onClick={() =>
          run("Session.refresh", async () => {
            await handle.provider.refreshSession();
            SampleLog.i("Session", "refreshed");
          })
        }
      >
        Refresh session
      </Button>
      <ErrorText error={error} />
    </Card>
  );
}
