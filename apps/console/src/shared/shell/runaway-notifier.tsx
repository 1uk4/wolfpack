"use client";
// OS notification when the runaway watchdog kills agent processes: a fresh `runaway-killed` activity event. Same gates as the reply notifier:
// the desktop shell notifies itself; a browser needs granted permission, and claimOnce keeps several tabs to one notification.
import { useEffect } from "react";
import type { ReactNode } from "react";
import { parseActivityEvent } from "@wolfpack/protocol";
import { useTopic } from "../events";
import { linkFromFocused } from "../panes/pane-context";
import { desktopBridge } from "./electron-chrome";
import { claimOnce } from "./reply-notices";
import type { TabLocks } from "./reply-notices";
import { rememberSeen, runawayNotice } from "./runaway-notice";

const SEEN_KEY = "wolfpack.runaway.seen";
function loadSeen(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function RunawayNotifier(): ReactNode {
  useTopic("pack.activity", (frame) => {
    const r = parseActivityEvent((frame as { event?: unknown }).event);
    if (!r.ok) return;
    const seen = loadSeen();
    const n = runawayNotice(r.event, Date.now(), seen);
    if (!n) return;
    // The desktop shell shows the OS notification itself (one window, no tab claim); a browser needs the granted permission.
    if (!desktopBridge()?.notify && (typeof Notification === "undefined" || Notification.permission !== "granted")) return;
    try {
      localStorage.setItem(SEEN_KEY, JSON.stringify(rememberSeen(seen, r.event.id)));
    } catch {
      /* storage full or blocked: a repeat is better than none */
    }
    const bridge = desktopBridge();
    if (bridge?.notify) {
      bridge.notify({ key: n.key, title: n.title, body: n.body, href: `#${n.route ?? "/threads"}`, always: true });
      return;
    }
    const deliver = () => {
      const note = new Notification(n.title, { body: n.body, tag: n.key });
      note.onclick = () => {
        window.focus();
        if (n.route && !linkFromFocused(n.route)) window.location.hash = `#${n.route}`;
      };
    };
    void claimOnce(typeof navigator === "undefined" ? undefined : (navigator.locks as TabLocks | undefined), n.key, deliver);
  });
  // A click on the desktop notification: main focused the window and sends the href back; open it like a click on the thread.
  useEffect(
    () =>
      desktopBridge()?.onNavigate?.((href) => {
        if (href.startsWith("#/")) window.location.hash = href;
      }),
    [],
  );
  return null;
}
