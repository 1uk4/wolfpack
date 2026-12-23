"use client";
import { Loader2, RotateCw, WifiOff } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

const RETRY_TIMEOUT_MS = 10_000;

/** Neutral screen while the first contact is pending: no data, no address. */
export function ConnectingSplash(): ReactNode {
  return (
    <main role="status" aria-label="Connecting" className="fixed inset-0 z-50 flex items-center justify-center bg-background text-neutral-500">
      <Loader2 className="size-6 animate-spin" aria-hidden="true" />
    </main>
  );
}

/** Full page shown instead of the app while the hub is unreachable. Carries no pack data: no names, no hub address, nothing cached. */
export function UnreachablePage({ onRetry }: { onRetry: () => Promise<boolean> }): ReactNode {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const retry = async (): Promise<void> => {
    setBusy(true);
    setFailed(false);
    let t: ReturnType<typeof setTimeout> | undefined;
    let ok = false;
    try {
      ok = await Promise.race([onRetry().catch(() => false), new Promise<boolean>((r) => (t = setTimeout(() => r(false), RETRY_TIMEOUT_MS)))]);
    } finally {
      clearTimeout(t);
    }
    setBusy(false);
    setFailed(!ok);
  };
  return (
    <main
      className="fixed inset-0 z-50 flex w-full items-center justify-center overflow-auto bg-background p-6 text-foreground"
      style={{ paddingTop: "max(1.5rem, var(--safe-top))", paddingBottom: "max(1.5rem, var(--safe-bottom))" }}
    >
      <section className="flex w-full max-w-md flex-col gap-4">
        <WifiOff aria-hidden="true" className="size-8 text-neutral-500" />
        <h1 ref={heading} tabIndex={-1} className="text-xl font-medium outline-none">
          Can't reach your pack
        </h1>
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
