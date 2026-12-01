import { useEffect, useRef, useState } from "react";
import type { ProviderHandle } from "../../sdk/RainSession";
import { Button, Card, ErrorText, styles } from "../../ui/components";
import { useAction } from "../../ui/useAction";

type Secret = "phrase" | "ethereum" | "solana";

const LABELS: Record<Secret, string> = {
  phrase: "Recovery phrase",
  ethereum: "Ethereum private key",
  solana: "Solana private key",
};

/**
 * Tap to reveal. Each secret renders inside the wallet vendor's isolated iframe, so this page never
 * holds the value and nothing can log it.
 */
export function ExportKeysCard({
  handle,
}: {
  handle: Extract<ProviderHandle, { mode: "rain" | "turnkey" }>;
}) {
  const container = useRef<HTMLDivElement>(null);
  const frame = useRef<{ close(): void } | null>(null);
  const [shown, setShown] = useState<Secret | null>(null);
  const { busy, error, run } = useAction();

  const hide = () => {
    frame.current?.close();
    frame.current = null;
    setShown(null);
  };

  useEffect(() => () => frame.current?.close(), []);

  const reveal = (secret: Secret) =>
    run(`Export.${secret}`, async () => {
      hide();
      const target = container.current;
      if (!target) return;
      const provider = handle.provider;
      frame.current =
        secret === "phrase"
          ? await provider.exportRecoveryPhrase({ container: target })
          : await provider.exportPrivateKey(secret, { container: target });
      setShown(secret);
    });

  return (
    <Card title="Export keys">
      <p className={styles.muted}>
        Anyone with these controls the wallet. Gate this behind your own re-authentication in a real app.
      </p>
      <div className={styles.row}>
        {(Object.keys(LABELS) as Secret[]).map((secret) => (
          <Button key={secret} busy={busy === `Export.${secret}`} onClick={() => reveal(secret)}>
            Show {LABELS[secret].toLowerCase()}
          </Button>
        ))}
        {shown && (
          <Button variant="danger" onClick={hide}>
            Hide
          </Button>
        )}
      </div>
      <div ref={container} className={styles.secret} />
      <ErrorText error={error} />
    </Card>
  );
}
