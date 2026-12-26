/**
 * Feeds activity records from wolfd into the machine outbox (work-wolfpack-XtkCZpn, F12 task 6).
 *
 * The channel is a file lane, like the contribution feed (feed.ts): a wolfd that has `WOLFPACK_ACTIVITY_LANE` set writes each
 * durable activity event as `<kbOps>/activity/<wolf>/<event id>.json` (temp file, then rename). workerd scans the lanes of the
 * wolves it hosts and queues each valid event as an `activity` outbox item whose id (the Idempotency-Key) IS the event id, so a
 * crash between the enqueue and the unlink re-enqueues the same id (absorbed by the outbox) and a replay to the hub is deduped by
 * key. Only a file that was queued is removed; an invalid file stays in place (logged once per path).
 *
 * Off by default: workerd scans only when `WORKERD_ACTIVITY_FEED=1` (or the run option), and wolfd writes the lane only when the
 * env var names one. Without either, wolfd posts to the hub directly as before.
 */
import { readFileSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { ACTIVITY_OUTBOX_PATH, parseActivityEvent } from "@wolfpack/protocol";
import type { Outbox } from "./outbox.js";

const WOLF_RE = /^[a-z0-9][a-z0-9._-]*$/;
const ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

export interface ActivityFeedResult {
  queued: number;
  /** Files left in the lane (invalid, or not queueable). */
  skipped: number;
}

/** `<kbOps>/activity/<wolf>`: the lane directory for one wolf. */
export function activityLaneDir(kbOps: string, wolf: string): string {
  return join(kbOps, "activity", wolf);
}

/** One pass over the activity lanes of `wolves`. Never throws. `warned` carries the log-once memory across passes. */
export function feedActivity(
  kbOps: string,
  wolves: string[],
  outbox: Pick<Outbox, "enqueue">,
  log: (m: string) => void = () => {},
  warned: Set<string> = new Set(),
): ActivityFeedResult {
  const res: ActivityFeedResult = { queued: 0, skipped: 0 };
  const warnOnce = (key: string, msg: string) => {
    if (warned.has(key)) return;
    warned.add(key);
    log(`[workerd] activity ${msg}`);
  };
  for (const wolf of wolves) {
    if (!WOLF_RE.test(wolf)) continue;
    const lane = activityLaneDir(kbOps, wolf);
    let names: string[];
    try {
      names = readdirSync(lane).sort(); // event ids are time-ordered by the writer's file mtime below
    } catch {
      continue;
    }
    // Enqueue order = emit order: oldest first by mtime, name as the tie-break.
    const files = names
      .filter((n) => n.endsWith(".json") && !n.startsWith(".") && !/\.tmp-/.test(n))
      .map((n) => {
        try {
          const st = statSync(join(lane, n));
          return st.isFile() ? { n, t: st.mtimeMs } : undefined;
        } catch {
          return undefined;
        }
      })
      .filter((x): x is { n: string; t: number } => !!x)
      .sort((a, b) => a.t - b.t || (a.n < b.n ? -1 : 1));
    for (const { n } of files) {
      const file = join(lane, n);
      let ev: ReturnType<typeof parseActivityEvent>;
      let pack = "";
      try {
        const raw = JSON.parse(readFileSync(file, "utf-8")) as Record<string, unknown>;
        // wolfd leaves `pack` empty: the hub fills it in from the token, so validate with a stand-in and send the pack as written.
        pack = typeof raw?.pack === "string" ? raw.pack : "";
        ev = parseActivityEvent(raw && typeof raw === "object" ? { ...raw, pack: pack || "-" } : raw);
      } catch (e) {
        warnOnce(`io:${file}`, `file ${JSON.stringify(file)} not readable, left in place: ${(e as Error).message}`);
        res.skipped++;
        continue;
      }
      if (!ev.ok || !ID_RE.test(ev.event.id)) {
        warnOnce(file, `file ${JSON.stringify(file)} is not a valid event, left in place`);
        res.skipped++;
        continue;
      }
      try {
        outbox.enqueue({ type: "activity", wolf, method: "POST", path: ACTIVITY_OUTBOX_PATH, body: { v: 1, events: [{ ...ev.event, pack }] } }, ev.event.id);
      } catch (e) {
        // (The same id with the same content, a file seen twice, is absorbed by enqueue and returns the queued item.)
        warnOnce(`q:${file}`, `file ${JSON.stringify(file)} not queued yet: ${(e as Error).message}`);
        res.skipped++;
        continue;
      }
      try {
        unlinkSync(file);
        res.queued++;
      } catch (e) {
        log(`[workerd] activity file ${JSON.stringify(file)} queued but not removed: ${(e as Error).message}`);
      }
    }
  }
  return res;
}
