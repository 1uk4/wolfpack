/** Which children need their thread at startup. Anything not plainly finished and idle does. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildRecord } from "./store/subagent-store.js";

export function threadNeeds(den: string, records: readonly ChildRecord[]): (rec: ChildRecord) => boolean {
  let named: Set<string>;
  try {
    named = new Set([...records.map((r) => r.parentThreadId), ...queuedMessageThreads(den), ...toolAskThreads(den)]);
  } catch {
    return () => true; // cannot tell what waits on disk: attach them all
  }
  return (rec) =>
    // (stopped and failed children keep their open cards)
    rec.state !== "done" ||
    !!rec.resuming ||
    !!rec.ownerTaskId ||
    rec.outbox.length > 0 ||
    !!rec.pending?.length ||
    !!(rec.workspace && existsSync(rec.workspace.path)) ||
    named.has(rec.id);
}

function orAbsent<T>(read: () => T, absent: T): T {
  try {
    return read();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return absent;
    throw e;
  }
}

/** Threads with held or queued messages on disk (`<den>/held|queued/<thread id>.json`), which only a thread delivers. */
function queuedMessageThreads(den: string): string[] {
  return ["held", "queued"].flatMap((dir) =>
    orAbsent(() => readdirSync(join(den, dir)), [])
      .filter((f) => f.endsWith(".json"))
      .map((f) => decodeURIComponent(f.slice(0, -5))),
  );
}

/** Threads an unfinished service call will still write to or put a card in. */
function toolAskThreads(den: string): string[] {
  type Row = { thread?: string; also?: string[]; phase?: string; report?: boolean; told?: boolean };
  const file = orAbsent(() => JSON.parse(readFileSync(join(den, "connections", "tool-asks.json"), "utf8")) as { asks: Row[]; intents: Row[] }, {
    asks: [],
    intents: [],
  });
  const open = file.asks.filter((a) => a.phase !== "finished" || a.report || !a.told);
  return [...open, ...file.intents].flatMap((r) => [r.thread ?? "", ...(r.also ?? [])]);
}
