/**
 * The conversation -> thread map (ADR 0039). Usage rows name the engine conversation (`session: conv-<id>`);
 * threads have their own id (`<wolf>/<kind>-<item>`). wolfd records each pair in a small persisted file
 * (`<den>/factory/conv-threads.json`, `{"conv-3": "alpha/feature-X"}`), and reads resolve old rows through it.
 * The ledger is never rewritten: resolution happens on the events a reader holds in memory.
 */
import fs from "node:fs";
import path from "node:path";
import type { UsageEvent } from "./usage-log.js";

export interface ConvThreadMap {
  /** Record that conversation `cid` (the bare id, not `conv-<id>`) is thread `threadId`. */
  record(cid: string, threadId: string): void;
  /** Make the map exactly these pairs: conversations of removed threads drop out (their rows stay unthreaded). */
  replaceAll(pairs: Array<{ cid: string; threadId: string }>): void;
  /** The thread of a usage row's `session` (`conv-<id>`), or undefined. */
  resolve(session: string | undefined): string | undefined;
}

const sessionOf = (cid: string): string => `conv-${cid}`;

function readFile(file: string): Record<string, string> {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter(([k, v]) => k.startsWith("conv-") && typeof v === "string")) as Record<string, string>;
  } catch {
    return {}; // none yet, or unreadable: every row stays unthreaded
  }
}

/** A map backed by `file`. Reads the file on every `resolve`, so a CLI sees what wolfd wrote after it started. */
export function createConvThreadMap(o: { file: string }): ConvThreadMap {
  const save = (state: Record<string, string>): void => {
    try {
      fs.mkdirSync(path.dirname(o.file), { recursive: true });
      const tmp = `${o.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
      fs.renameSync(tmp, o.file);
    } catch {
      /* the map must never fail a turn */
    }
  };
  return {
    record(cid, threadId) {
      const state = readFile(o.file);
      if (state[sessionOf(cid)] === threadId) return;
      save({ ...state, [sessionOf(cid)]: threadId });
    },
    replaceAll(pairs) {
      save(Object.fromEntries(pairs.map((p) => [sessionOf(p.cid), p.threadId])));
    },
    resolve(session) {
      return session ? readFile(o.file)[session] : undefined;
    },
  };
}

/**
 * Events with `thread` filled from the map where the row has none. Conversation ids are per wolf (the ledger holds every
 * wolf's rows), so `mapFor` returns the map of the row's wolf, or undefined when that wolf has none.
 * New objects; the input and the ledger are untouched.
 */
export function resolveThreads(events: UsageEvent[], mapFor: (wolf: string) => Pick<ConvThreadMap, "resolve"> | undefined): UsageEvent[] {
  const cache = new Map<string, string | undefined>();
  return events.map((e) => {
    if (e.thread !== undefined || !e.session) return e;
    const key = `${e.wolf}\0${e.session}`;
    if (!cache.has(key)) cache.set(key, mapFor(e.wolf)?.resolve(e.session));
    const thread = cache.get(key);
    return thread ? { ...e, thread } : e;
  });
}

/** Where wolfd keeps a den's map. */
export const convThreadsFile = (den: string): string => path.join(den, "factory", "conv-threads.json");
