"use client";
import { Activity, useState } from "react";
import type { ReactNode } from "react";
import type { ThreadApi } from "../api";
import { dropRecent, keepCap, touchRecent } from "../model/kept-threads";
import { ThreadPage } from "./thread-page";
import { goTo } from "../../../shared/shell/route-seam";

/**
 * The thread page for `id`, plus the last threads left, mounted but hidden (React Activity) so a revisit shows the chat at once
 * instead of re-rendering thousands of rows. A hidden view's effects are unmounted (no listeners, polling, pins, leases); its state stays.
 * Only the visible view gets the hash. With no `id` (the thread list is showing) every kept view is hidden, so a thread -> list -> thread
 * trip keeps the cache. A removed or missing thread is dropped from the list, until its id is opened again.
 */
export function ThreadPageHost({
  api,
  id,
  hash,
  catchUpMs,
}: {
  api: ThreadApi;
  id: string | null;
  hash: string;
  /** Catch-up window after a reveal, ms (tests only). */ catchUpMs?: number;
}): ReactNode {
  // The cap is read once per mount: changing the wp.threadKeep flag needs a reload.
  const [cap] = useState(() => keepCap());
  const listCap = cap <= 1 ? 0 : cap;
  const [recent, setRecent] = useState<readonly string[]>(() => (id ? [id] : []));
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());
  const [seenId, setSeenId] = useState(id);
  const [reveals, setReveals] = useState<Readonly<Record<string, number>>>({});
  // Derived state, updated during render: opening an id again forgets that it was gone; the current thread leads the list.
  if (id !== seenId) {
    setSeenId(id);
    if (id && gone.has(id)) setGone((g) => new Set([...g].filter((x) => x !== id)));
    // A kept page shown again is a reveal (count +1); a page not kept is a first open (count 0).
    if (id) {
      const n = recent.includes(id) ? (reveals[id] ?? 0) + 1 : 0;
      if (n !== (reveals[id] ?? 0)) setReveals({ ...Object.fromEntries(Object.entries(reveals).filter(([k]) => recent.includes(k))), [id]: n });
    }
  }
  const kept = [...gone].reduce((r, g) => (g === id ? r : dropRecent(r, g)), recent);
  const next = id ? touchRecent(kept, id, cap) : kept.length <= listCap ? kept : kept.slice(0, listCap);
  if (next !== recent) setRecent(next);
  const setMissing = (rid: string, missing: boolean) =>
    setGone((g) => (g.has(rid) === missing ? g : missing ? new Set(g).add(rid) : new Set([...g].filter((x) => x !== rid))));
  return (
    <>
      {next.map((rid) => (
        <Activity key={rid} mode={rid === id ? "visible" : "hidden"}>
          <ThreadPage
            api={api}
            id={rid}
            hash={rid === id ? hash : ""}
            active={rid === id}
            catchUpMs={catchUpMs}
            revealSeq={reveals[rid] ?? 0}
            onRemoved={() => {
              setMissing(rid, true);
              goTo("#/threads");
            }}
            onMissing={(m) => setMissing(rid, m)}
          />
        </Activity>
      ))}
    </>
  );
}
