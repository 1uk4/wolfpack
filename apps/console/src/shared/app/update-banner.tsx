"use client";
import { Download, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { DISMISS_KEY, bannerLine, signature } from "./updates-model";
import { loadOf } from "../query/hooks";
import { useUpdates } from "../../systems/updates/hooks";

function readDismissed(): string | null {
  try {
    return localStorage.getItem(DISMISS_KEY);
  } catch {
    return null;
  }
}

/**
 * A quiet line at the top of the content when something in the pack is behind a newer release. Links to the Updates page; dismissing it
 * hides it for this set of versions (a newer release shows it again). Loading, an error or no hub shows nothing: the page has the detail.
 */
export function UpdateBanner(): ReactNode {
  const load = loadOf(useUpdates());
  const [dismissed, setDismissed] = useState<string | null>(readDismissed);
  if (load.status !== "ready") return null;
  const line = bannerLine(load.data, dismissed);
  if (!line) return null;
  const dismiss = () => {
    const sig = signature(load.data);
    try {
      localStorage.setItem(DISMISS_KEY, sig);
    } catch {
      /* private mode: it hides for this session only */
    }
    setDismissed(sig);
  };
  return (
    <div
      role="status"
      style={{ paddingLeft: "max(0.75rem, var(--safe-left))", paddingRight: "max(0.75rem, var(--safe-right))" }}
      className="border-b border-neutral-500/20 bg-neutral-500/5"
    >
      <div className="flex min-h-11 items-center gap-2 text-sm">
        <Download aria-hidden="true" className="size-4 shrink-0" />
        <span>{line}</span>
        <a href="#/pack/updates" className="inline-flex min-h-11 items-center px-2 font-medium underline">
          See what is new
        </a>
        <button
          type="button"
          aria-label="Dismiss"
          onClick={dismiss}
          className="ml-auto inline-flex size-11 items-center justify-center rounded-md hover:bg-neutral-500/10"
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      </div>
    </div>
  );
}
