"use client";
// The shell's needs-you notifications (no UI): what waits for the owner comes from GET /v1/needs-you. Mounted once in shell.tsx, independent of the
// sidebar, so it also runs on a phone, with the sidebar collapsed and on the home thread. The list itself is the pinned section in the Threads list.
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import type { NeedsYouItem } from "@wolfpack/protocol";
import { linkFromFocused } from "../panes/pane-context";
import { useFrameNeedsYou } from "./frame-data";
import { notifyFresh } from "./needs-you-model";

/**
 * OS notifications for new cards: only while the page is hidden, and only once the owner has allowed them (asked on a click). The text is
 * "Needs you" and the wolf's name: a card's own words stay off the lock screen.
 */
function useOsNotifications(items: readonly NeedsYouItem[] | null, stale: readonly string[]): void {
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!items) return;
    const { fresh, seen: next } = notifyFresh(seen.current, { items, stale });
    seen.current = next;
    if (typeof Notification === "undefined" || Notification.permission !== "granted" || document.visibilityState !== "hidden") return;
    for (const c of fresh) {
      const n = new Notification("Needs you", { body: c.wolf ?? "", tag: c.key });
      n.onclick = () => {
        window.focus();
        const t = c.hostThreadId ?? c.threadId;
        if (t) {
          const route = `/threads?id=${encodeURIComponent(t)}`;
          if (!linkFromFocused(route)) window.location.hash = `#${route}`;
        }
      };
    }
  }, [items, stale]);
}

export function NeedsYouNotify(): ReactNode {
  const { load } = useFrameNeedsYou();
  const data = load.status === "ready" ? load.data : null;
  useOsNotifications(data && load.status === "ready" && load.asOf === null ? data.items : null, data?.stale ?? []);
  return null;
}
