"use client";
import { Loader2, RotateCw, WifiOff } from "lucide-react";
import { useState, type ReactNode } from "react";

/** Full page shown instead of the app while the hub is unreachable. Carries no pack data: no names, no hub address, nothing cached. */
export function UnreachablePage({ onRetry }: { onRetry: () => Promise<boolean> }): ReactNode {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const retry = async (): Promise<void> => {
    setBusy(true);
    setFailed(false);
    const ok = await onRetry().catch(() => false);
    setBusy(false);
    setFailed(!ok);
  };
  return (
    <main
      className="flex min-h-dvh w-full items-center justify-center bg-white p-6 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100"
      style={{ paddingTop: "max(1.5rem, var(--safe-top))", paddingBottom: "max(1.5rem, var(--safe-bottom))" }}
    >
      <section className="flex w-full max-w-md flex-col gap-4">
        <WifiOff aria-hidden="true" className="size-8 text-neutral-500" />
        <h1 className="text-xl font-medium">Can't reach your pack</h1>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          Your pack is private: it can only be reached over your Tailscale network. Connect to Tailscale on this device, then try again.
        </p>
        <ol className="list-decimal space-y-1 pl-5 text-sm">
          <li>Open the Tailscale app.</li>
          <li>Turn it on, and sign in if it asks.</li>
          <li>Make sure this device shows as connected.</li>
          <li>Come back here and tap Retry.</li>
        </ol>
        <button
          type="button"
          onClick={() => void retry()}
          disabled={busy}
          className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-md border border-neutral-300 px-4 text-sm disabled:opacity-60 dark:border-neutral-700"
        >
          {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <RotateCw className="size-4" aria-hidden="true" />}
          Retry
        </button>
        <p role="status" className="min-h-5 text-sm text-neutral-600 dark:text-neutral-400">
          {failed ? "Still can't reach it." : ""}
        </p>
      </section>
    </main>
  );
}
