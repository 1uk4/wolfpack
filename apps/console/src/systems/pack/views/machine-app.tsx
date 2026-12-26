"use client";
// The Mac app's own updater block on the Machines section (PK-03.11, PK-03.24). It talks to the desktop bridge (`window.wolfpack`), not the hub:
// the app downloads updates in the background and asks for a restart. Without the bridge (a browser) nothing is shown.
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "../../../shared/ui/page";
import { desktopBridge, type DesktopBridge } from "../../../shared/shell/electron-chrome";

/** What the desktop preload adds for updates; the shell's own bridge type does not list it. */
interface AppBridge extends DesktopBridge {
  version?: string;
  checkForUpdates?: () => Promise<{ ok: boolean; error?: string; note?: string }>;
  installUpdate?: () => void;
  onUpdateStatus?: (cb: (s: { status: string; version?: string }) => void) => (() => void) | void;
}

/** The text of the app's answer to Check now. */
export const appCheckNote = (r: { ok: boolean; error?: string; note?: string }): { text: string; ok: boolean } =>
  r.ok ? { text: r.note ?? "You're up to date.", ok: true } : { text: r.error ?? "Couldn't check for updates", ok: false };

export function AppUpdateBlock(): ReactNode {
  const bridge = desktopBridge() as AppBridge | undefined;
  const [ready, setReady] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null);
  useEffect(() => {
    const off = bridge?.onUpdateStatus?.((s) => {
      if (s.status === "downloaded" && s.version) setReady(s.version);
    });
    return () => {
      if (typeof off === "function") off();
    };
  }, [bridge]);
  if (!bridge?.checkForUpdates) return null;
  const check = () => {
    setChecking(true);
    setNote(null);
    void bridge.checkForUpdates!()
      .then(
        (r) => setNote(appCheckNote(r)),
        () => setNote(appCheckNote({ ok: false })),
      )
      .finally(() => setChecking(false));
  };
  return (
    <div data-testid="machine-app-update" className="border-b border-border px-4 py-3 text-sm text-muted-foreground">
      <p>Updates install by themselves: the app downloads them in the background and asks you to restart.</p>
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <span className="text-foreground">{bridge.version ? `Wolfpack v${bridge.version}` : "Wolfpack"}</span>
        {ready && bridge.installUpdate ? <Button onClick={() => bridge.installUpdate?.()}>{`Restart to update to v${ready}`}</Button> : null}
        <button
          type="button"
          data-testid="machine-app-check"
          disabled={checking}
          onClick={check}
          className="inline-flex min-h-11 items-center rounded-md border border-border px-3 text-sm hover:bg-accent disabled:opacity-50"
        >
          Check now
        </button>
      </div>
      {note ? (
        <p role={note.ok ? "status" : "alert"} className={note.ok ? "pt-1 text-foreground" : "pt-1 text-destructive"}>
          {note.text}
        </p>
      ) : null}
    </div>
  );
}
