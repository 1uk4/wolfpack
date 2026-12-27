"use client";
// The desktop app's restart banner: a small fixed card, bottom-right, shown when the shell has staged an update. Browsers never see it.
// A downloaded update installs on quit anyway, so the X is a courtesy: the dismissal is remembered per version.
import { X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Hint } from "../ui/hint";
import { zClass } from "../ui/z-layers";
import { useAppBridge } from "./app-bridge";
import { useAppUpdateState } from "./app-update-state";

export const BANNER_DISMISS_KEY = "wolfpack.updateBanner.dismissed";

function readDismissed(): string | null {
  try {
    return window.localStorage.getItem(BANNER_DISMISS_KEY);
  } catch {
    return null;
  }
}

export function DesktopUpdateBanner(): ReactNode {
  const bridge = useAppBridge();
  const app = useAppUpdateState();
  const [dismissed, setDismissed] = useState<string | null>(readDismissed);
  // `ready` covers a window opened after the download: it gets no push, only the seeded state.
  if (!bridge || app?.state !== "ready") return null;
  const key = app.latest ?? "update";
  if (dismissed === key) return null;
  const dismiss = () => {
    setDismissed(key);
    try {
      window.localStorage.setItem(BANNER_DISMISS_KEY, key);
    } catch {
      /* storage unavailable: hidden for this page view only */
    }
  };
  return (
    <div
      data-testid="update-banner"
      data-above-cover=""
      className={`fixed right-4 bottom-4 ${zClass.toast} flex items-center gap-3 rounded-lg border border-border bg-popover px-4 py-3 shadow-lg`}
    >
      <div className="text-sm">
        <span className="font-medium">Wolfpack {app.latest ?? "update"} is ready</span>
        <span className="text-muted-foreground">, restart to update</span>
      </div>
      <button
        type="button"
        data-testid="update-restart"
        onClick={() => bridge.installUpdate?.()}
        className="min-h-11 rounded-md bg-accent px-3 text-sm font-medium transition-colors hover:bg-accent/80"
      >
        Restart
      </button>
      <Hint label="Dismiss">
        <button
          type="button"
          aria-label="Dismiss"
          onClick={dismiss}
          className="-mr-2 flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/80 hover:text-foreground"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </Hint>
    </div>
  );
}
