/**
 * Turn-boundary stamping (docs/design/restructure/10-usage.md section 2; ADR 0007).
 * Chat rows are read from the session stores after the turn, so the harness records a snapshot
 * {session, machine, workspace, item, at} at each turn boundary and the ingest applies it to rows
 * it is about to append. A rebind between the boundary and the ingest therefore cannot change a row.
 * `thread` stays unset here: thread identity waits on F13 (F10-11 resolves old rows from conv-<id> at read time).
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
  /** ISO time of the turn boundary. */
  at: string;
}

/** A conversation whose every row carries these values (a subagent: the parent's item). */
export interface StampPin {
  session: string;
  machine: string;
  workspace?: string;
  item?: string;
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

const DEFAULT_MAX = 500;
const MAX_PINS = 500;

export function createStampRegistry(o: { file: string; max?: number }): StampRegistry {
  const max = o.max ?? DEFAULT_MAX;
  const state: Stored = { snapshots: [], pins: {} };
  try {
    const raw = JSON.parse(fs.readFileSync(o.file, "utf8")) as Partial<Stored>;
    if (Array.isArray(raw.snapshots)) state.snapshots = raw.snapshots.filter((s) => s && typeof s.session === "string" && typeof s.at === "string");
    if (raw.pins && typeof raw.pins === "object") state.pins = raw.pins;
  } catch {
    /* none yet, or unreadable: start empty */
  }
  const save = (): void => {
    try {
      fs.mkdirSync(path.dirname(o.file), { recursive: true });
      fs.writeFileSync(`${o.file}.tmp`, JSON.stringify(state));
      fs.renameSync(`${o.file}.tmp`, o.file);
    } catch {
      /* stamping must never fail a turn */
    }
  };
  const fill = (e: UsageEvent, v: { machine: string; workspace?: string; item?: string }): UsageEvent => ({
    ...e,
    ...(e.machine === undefined ? { machine: v.machine } : {}),
    ...(e.workspace === undefined && v.workspace ? { workspace: v.workspace } : {}),
    ...(e.item === undefined && v.item ? { item: v.item } : {}),
  });
  return {
    snapshot(s) {
      state.snapshots.push(s);
      if (state.snapshots.length > max) state.snapshots = state.snapshots.slice(-max);
      save();
    },
    pin(p) {
      state.pins[p.session] = p;
      const keys = Object.keys(state.pins);
      for (const k of keys.slice(0, Math.max(0, keys.length - MAX_PINS))) delete state.pins[k];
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
      return fill(e, at ?? mine[mine.length - 1]!);
    },
  };
}
