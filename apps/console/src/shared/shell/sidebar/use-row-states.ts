"use client";
import type { AnyThreadSummary } from "@wolfpack/protocol";
import { useEffect, useState } from "react";
import { startVisibleTimer } from "../../thread/thread-lists";
import { threadLine, type ThreadLine } from "../../thread/thread-state";
import { useFrameNeedsYou, type FrameWolf } from "../frame-data";
import { stateDemo } from "./state-demo";

const BUSY_POLL_MS = 30_000;

export function useRowStates(
  fetched: readonly AnyThreadSummary[] | null,
  wolves: ReadonlyMap<string, FrameWolf>,
  reload: () => Promise<void>,
): (t: AnyThreadSummary) => ThreadLine {
  const busy = (fetched ?? []).some((t) => t.status === "busy" || t.compactingSince !== undefined);
  useEffect(() => (busy ? startVisibleTimer(() => void reload(), BUSY_POLL_MS, document) : undefined), [busy, reload]);
  const [, setMinute] = useState(0);
  useEffect(() => startVisibleTimer(() => setMinute((n) => n + 1), 60_000, document), []);
  const needsYou = useFrameNeedsYou().load;
  const needsSince = new Map<string, string>(stateDemo().needsSince);
  for (const i of needsYou.status === "ready" ? needsYou.data.items : []) {
    const id = i.kind === "card" ? (i.hostThreadId ?? i.threadId) : undefined;
    if (id && !needsSince.has(id)) needsSince.set(id, i.raisedAt);
  }
  return (t) => threadLine(t, { needsSince: needsSince.get(t.id), away: wolves.get(t.wolf)?.online === false });
}
