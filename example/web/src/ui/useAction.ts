import { useCallback, useState } from "react";
import { errorMessage, SampleLog } from "../sdk/SampleLog";

/**
 * Busy and error state for buttons. `run` calls `action` synchronously, so a passkey ceremony
 * started inside it still counts as part of the click (Safari requires that for WebAuthn).
 */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (label: string, action: () => Promise<void>): Promise<boolean> => {
    setBusy(label);
    setError(null);
    try {
      await action();
      return true;
    } catch (caught) {
      const message = errorMessage(caught);
      SampleLog.e(label, message);
      setError(message);
      return false;
    } finally {
      setBusy(null);
    }
  }, []);

  return { busy, error, setError, run };
}
