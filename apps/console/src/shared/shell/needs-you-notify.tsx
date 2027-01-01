"use client";
// The shell's needs-you notifications (no UI): what waits for the owner comes from GET /v1/needs-you. Mounted once in shell.tsx, not in the sidebar, so it also runs on a phone, with the sidebar collapsed and on the home thread. The list itself is the pinned section in the Threads list.
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { needsYouText } from "@wolfpack/protocol";
import type { NeedsYouItem } from "@wolfpack/protocol";
import { linkFromFocused } from "../panes/pane-context";
import { desktopBridge } from "./electron-chrome";
import { useFrameNeedsYou, useFramePush } from "./frame-data";
import type { PushState } from "../query/push-hooks";
import { addressOf } from "./needs-you-loop-open";
import { noticeKey, notifyFresh } from "./needs-you-model";
import { useSystems } from "./systems-context";
import { claimOnce, isWatched, watchedByATab, watchingLock } from "./tab-claim";
import type { TabLocks } from "./tab-claim";

const tabLocks = (): TabLocks | undefined => (typeof navigator === "undefined" ? undefined : (navigator.locks as TabLocks | undefined));

function useWatchingLock(answered: boolean) {
  const sync = useRef<() => Promise<unknown>>(async () => {});
  useEffect(() => {
    if (!answered) return;
    const lock = watchingLock(tabLocks());
    const update = () => void lock.sync();
    sync.current = () => lock.sync();
    update();
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    window.addEventListener("pagehide", lock.drop);
    document.addEventListener("visibilitychange", update);
    // Leaving the app from inside one of our iframes, or coming back into one, fires nothing on this window.
    const timer = setInterval(update, 1000);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
      window.removeEventListener("pagehide", lock.drop);
      document.removeEventListener("visibilitychange", update);
      lock.drop();
    };
  }, [answered]);
  return sync;
}

const KEPT_MAX_AGE_MS = 30 * 60_000;
const PUSH_UNREAD_MS = 5 * 60_000;

/** Whether push covers this browser. A read of it that failed or is still out keeps the last answer, for PUSH_UNREAD_MS. */
function usePushCovers(push: PushState): boolean {
  const unread = push.kind === "loading" || push.kind === "failed";
  const last = useRef(false);
  if (!unread) last.current = push.kind === "on" && !push.lastError;
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (!unread) return setExpired(false);
    const timer = setTimeout(() => setExpired(true), PUSH_UNREAD_MS);
    return () => clearTimeout(timer);
  }, [unread]);
  return last.current && !(unread && expired);
}

/**
 * One OS notification per new waiting item. The desktop shell shows it itself; a browser needs the permission the owner gave (asked on a
 * click), only one tab shows it and none while any tab is watched. While push works here, the hub's push replaces it.
 */
function useOsNotifications(items: readonly NeedsYouItem[] | null, stale: readonly string[], pushOn: boolean): void {
  const seen = useRef<Set<string> | null>(null);
  // Left to push, and announced here if push stops working while they still wait.
  const left = useRef<string[]>([]);
  const { systems, hidden } = useSystems();
  const where = useRef({ systems, hidden, pushOn });
  where.current = { systems, hidden, pushOn };
  const syncWatching = useWatchingLock(items !== null && !desktopBridge()?.notify);
  useEffect(() => {
    if (!items) return;
    const { fresh, seen: next } = notifyFresh(seen.current, { items, stale });
    seen.current = next;
    const bridge = desktopBridge();
    // `raisedAt` is the wolf's clock: one ahead of this page's counts as recent.
    const kept = (i: NeedsYouItem) => left.current.includes(noticeKey(i)) && !(Date.now() - Date.parse(i.raisedAt) > KEPT_MAX_AGE_MS);
    const due = items.filter((i) => fresh.includes(i) || kept(i));
    const quiet = where.current.pushOn && !bridge?.notify;
    // A silent wolf's cards can be missing from one read and back in the next.
    const unlisted = left.current.filter((k) => stale.some((wolf) => k.startsWith(`card:${wolf}:`)) && !items.some((i) => noticeKey(i) === k));
    left.current = [...unlisted, ...(quiet ? due.map(noticeKey) : [])].slice(-50);
    if (quiet) return;
    if (!bridge?.notify && (typeof Notification === "undefined" || Notification.permission !== "granted")) return;
    const watching = isWatched();
    const locks = tabLocks();
    for (const item of due) {
      const key = noticeKey(item);
      if (watching) {
        // Claimed with nothing to show, so a tab that judges this item after the owner has left stays quiet.
        if (!bridge?.notify) void claimOnce(locks, key, () => {});
        continue;
      }
      const href = addressOf(item, where.current.systems, where.current.hidden);
      const { title, body } = needsYouText(item);
      if (bridge?.notify) {
        // The desktop's main process takes only a path on the app's own origin.
        bridge.notify({ key, title, body, href: `/${href ?? ""}` });
        continue;
      }
      const deliver = () => {
        const note = new Notification(title, { body, tag: key });
        note.onclick = () => {
          window.focus();
          if (href && !linkFromFocused(href.slice(1))) window.location.hash = href;
        };
      };
      // A lock this tab still holds from before it was left must not silence it.
      void syncWatching
        .current()
        .then(() => watchedByATab(locks))
        .then((watched) => (watched ? undefined : claimOnce(locks, key, deliver)));
    }
  }, [items, stale, pushOn, syncWatching]);
}

export function NeedsYouNotify(): ReactNode {
  const { load, updatedAt } = useFrameNeedsYou();
  const data = load.status === "ready" ? load.data : null;
  // A reload restores the device copy before the hub answers, with no "as of" time: only an answer newer than this mount counts.
  const [mountedAt] = useState(() => new Date().toISOString());
  const fromHub = load.status === "ready" && load.asOf === null && updatedAt !== null && updatedAt >= mountedAt;
  // A push that did not arrive leaves this page as the only way to be told.
  const pushOn = usePushCovers(useFramePush().state);
  useOsNotifications(data && fromHub ? data.items : null, data?.stale ?? [], pushOn);
  return null;
}
