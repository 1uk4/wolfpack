/**
 * Turn-boundary stamping (docs/architecture/usage.md section 2; ADR 0018).
 * Chat rows are read from the session stores after the turn, so the harness records a snapshot
 * {session, machine, workspace, item, at} at each turn boundary and the ingest applies it to rows
 * it is about to append. A rebind between the boundary and the ingest therefore cannot change a row.
 * `thread` is the thread id at the boundary; rows from before it existed resolve through thread-map.ts at read time.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { UsageEvent } from "./usage-log.js";

/** The one machine-id accessor: WOLFPACK_MACHINE_ID (set by workerd from the hub host id), else the OS hostname. */
export function machineId(env: NodeJS.ProcessEnv = process.env, hostname: () => string = os.hostname): string {
  return env.WOLFPACK_MACHINE_ID?.trim() || hostname();
}

export interface StampSnapshot {
  session: string;
  machine: string;
  workspace?: string;
  item?: string;
  thread?: string;
  /** ISO time of the turn boundary. */
  at: string;
}

/** A conversation whose every row carries these values (a subagent: the parent's item). */
export interface StampPin {
  session: string;
  machine: string;
  workspace?: string;
  item?: string;
  thread?: string;
}

export interface StampRegistry {
  snapshot(s: StampSnapshot): void;
  pin(p: StampPin): void;
  /** The row with machine/workspace/item filled in (fields it already has are kept). Unknown sessions pass through. */
  apply(e: UsageEvent): UsageEvent;
}

interface Stored {
  snapshots: StampSnapshot[];
  pins: Record<string, StampPin>;
}

const DEFAULT_MAX = 20; // snapshots kept per session
const DEFAULT_MAX_SESSIONS = 500;
const DEFAULT_MAX_PINS = 500;
/** A row newer than every snapshot takes the latest one only inside this window (the ingest debounce); later it stays unstamped. */
const FALLBACK_WINDOW_MS = 60_000;

const isStr = (v: unknown): v is string => typeof v === "string";
const optStr = (v: unknown): boolean => v === undefined || isStr(v);
const validPin = (p: unknown): p is StampPin => {
  const x = p as StampPin | null;
  return !!x && typeof x === "object" && isStr(x.session) && isStr(x.machine) && optStr(x.workspace) && optStr(x.item) && optStr(x.thread);
};
const validSnapshot = (s: unknown): s is StampSnapshot => {
  const x = s as StampSnapshot | null;
  return (
    !!x &&
    typeof x === "object" &&
    isStr(x.session) &&
    isStr(x.machine) &&
    isStr(x.at) &&
    !Number.isNaN(Date.parse(x.at)) &&
    optStr(x.workspace) &&
    optStr(x.item) &&
    optStr(x.thread)
  );
};

export function createStampRegistry(o: { file: string; max?: number; maxSessions?: number; maxPins?: number }): StampRegistry {
  const max = o.max ?? DEFAULT_MAX;
  const maxSessions = o.maxSessions ?? DEFAULT_MAX_SESSIONS;
  const maxPins = o.maxPins ?? DEFAULT_MAX_PINS;
  const state: Stored = { snapshots: [], pins: {} };
  try {
    const raw = JSON.parse(fs.readFileSync(o.file, "utf8")) as Partial<Stored>;
    if (Array.isArray(raw.snapshots)) state.snapshots = raw.snapshots.filter(validSnapshot);
    if (raw.pins && typeof raw.pins === "object") for (const [k, p] of Object.entries(raw.pins)) if (validPin(p) && p.session === k) state.pins[k] = p;
  } catch {
    /* none yet, or unreadable: start empty */
  }
  const save = (): void => {
    try {
      fs.mkdirSync(path.dirname(o.file), { recursive: true });
      const tmp = `${o.file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state));
      fs.renameSync(tmp, o.file);
    } catch {
      /* stamping must never fail a turn */
    }
  };
  const fill = (e: UsageEvent, v: { machine: string; workspace?: string; item?: string; thread?: string }): UsageEvent => ({
    ...e,
    ...(e.machine === undefined ? { machine: v.machine } : {}),
    ...(e.workspace === undefined && v.workspace ? { workspace: v.workspace } : {}),
    ...(e.item === undefined && v.item ? { item: v.item } : {}),
    ...(e.thread === undefined && v.thread ? { thread: v.thread } : {}),
  });
  return {
    snapshot(s) {
      state.snapshots.push(s);
      // per-session cap: drop that session's oldest snapshots
      const mine = state.snapshots.filter((x) => x.session === s.session);
      if (mine.length > max) {
        const drop = new Set(mine.slice(0, mine.length - max));
        state.snapshots = state.snapshots.filter((x) => !drop.has(x));
      }
      // session cap: drop the session whose newest snapshot is the oldest
      const lastIdx = new Map<string, number>();
      state.snapshots.forEach((x, i) => lastIdx.set(x.session, i));
      if (lastIdx.size > maxSessions) {
        const evict = new Set(
          [...lastIdx]
            .sort((a, b) => a[1] - b[1])
            .slice(0, lastIdx.size - maxSessions)
            .map(([k]) => k),
        );
        state.snapshots = state.snapshots.filter((x) => !evict.has(x.session));
      }
      save();
    },
    pin(p) {
      delete state.pins[p.session]; // re-pins move to the end (newest)
      state.pins[p.session] = p;
      const keys = Object.keys(state.pins);
      for (const k of keys.slice(0, Math.max(0, keys.length - maxPins))) delete state.pins[k];
      save();
    },
    apply(e) {
      if (!e.session) return e;
      const pin = state.pins[e.session];
      if (pin) return fill(e, pin);
      const mine = state.snapshots.filter((s) => s.session === e.session);
      if (mine.length === 0) return e;
      const t = Date.parse(e.ts);
      const at = mine.filter((s) => Date.parse(s.at) >= t).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
      if (at) return fill(e, at);
      const latest = mine.reduce((a, b) => (Date.parse(b.at) >= Date.parse(a.at) ? b : a));
      return t - Date.parse(latest.at) <= FALLBACK_WINDOW_MS ? fill(e, latest) : e;
    },
  };
}
