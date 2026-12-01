import type { RainClient } from "@rainxyz/core";
import { RainSdkProvider, useRainClient } from "@rainxyz/react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { RainSession, type SessionSnapshot, useSession } from "../sdk/RainSession";
import { errorMessage } from "../sdk/SampleLog";
import { Banner, Card } from "../ui/components";

export interface ClientContext {
  readonly client: RainClient;
  readonly session: SessionSnapshot;
}

export function RequireClient({ children }: { children: (context: ClientContext) => ReactNode }) {
  const session = useSession();
  if (!session.sdk || !session.handle) {
    return (
      <Card>
        <p className="muted">
          No wallet yet. Log in on <Link to="/">Home</Link> first.
        </p>
      </Card>
    );
  }
  if (session.handle.mode === "portal" && session.chain.isSolana) {
    return <Banner tone="info">Portal holds no Solana account. Pick an EVM chain on Home.</Banner>;
  }
  return (
    <RainSdkProvider sdk={session.sdk}>
      <Resolved session={session}>{children}</Resolved>
    </RainSdkProvider>
  );
}

function Resolved({
  session,
  children,
}: {
  session: SessionSnapshot;
  children: (context: ClientContext) => ReactNode;
}) {
  const state = useRainClient(RainSession.providerId(session.handle?.mode ?? "rain"));
  if (state.status === "loading") return <p className="muted">Resolving wallet…</p>;
  if (state.status === "error") return <Banner tone="error">{errorMessage(state.error)}</Banner>;
  return <>{children({ client: state.client, session })}</>;
}
