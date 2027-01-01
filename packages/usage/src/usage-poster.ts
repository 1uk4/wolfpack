/**
 * The daily usage summary poster (ADR 0019, work-wolfpack-Q0Niqc5). Runs in workerd, with the machine token.
 *
 * A post replaces the machine's day, so one poster per machine builds the WHOLE day (rows stamped with this machine, or
 * unstamped) from its own ledger and each wolf's answer (wolf-cache.ts) and posts it with `usage.record`.
 * Past days are posted once, and again only if their summary changed (a late ingest or backfill). Today is re-posted every tick.
 * Posted days live in a small state file under the workerd data dir. A failed post is logged and retried at the next tick; the
 * poster never throws into workerd.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { readLedger } from "./ledger.js";
import type { PriceTable } from "./price-table.js";
import { summarizeMachineDays, type SummaryRow } from "./summary.js";
import { mergeWolfDays, type WolfUsageSource } from "./wolf-cache.js";
import type { MachineRow } from "./wolf-summary.js";

/** The per-machine switch: pack.yaml `machines.<id>.usage.hubSummaries`; anything but an explicit false is on (ADR 0019). */
export function hubSummariesEnabled(pack: unknown, machine: string): boolean {
  const m = (pack as { machines?: Record<string, { usage?: { hubSummaries?: unknown } }> } | null | undefined)?.machines?.[machine];
  return m?.usage?.hubSummaries !== false;
}

/**
 * Whether (and how) workerd runs the poster. Explicit `usage: {…}` always wins; `usage: false` is off. With no `usage` option the
 * poster runs only for the production entry: no `hub` and no `configDir` override, so a test that injects either never reads
 * the real ledger.
 */
export function usagePosterConfig(o: {
  usage?: { ledgerDir?: string; intervalMs?: number } | false;
  hub?: unknown;
  configDir?: string;
}): { ledgerDir?: string; intervalMs?: number } | undefined {
  if (o.usage === false) return undefined;
  if (o.usage) return o.usage;
  return o.hub === undefined && o.configDir === undefined ? {} : undefined;
}

/** The one client call the poster makes; the hub client (V1Api) satisfies it structurally. */
export interface UsagePostApi {
  usage: {
    record(args: {
      body: {
        machine: string;
        day: string;
        rows: Omit<SummaryRow, "day" | "machine">[];
      };
    }): Promise<unknown>;
  };
}

const DEFAULT_TIMEOUT_MS = 10_000;

export interface UsagePosterOptions {
  /** Longest wait for one hub post and for stop() (default 10 s). */
  timeoutMs?: number;
  /** The pack's usage.prices, for restated rows. */
  priceOverride?: PriceTable;
  wolves?: WolfUsageSource;
  wolfTimeoutMs?: number;
  onTick?: () => Promise<unknown>;
  /** The machine ledger (defaultLedgerDir()). */
  ledgerDir: string;
  /** The hub host id: the machine token may post only this machine. */
  machine: string;
  client: UsagePostApi;
  /** Where posted days are remembered, e.g. <workerd data dir>/usage-posted.json. */
  stateFile: string;
  log: (line: string) => void;
  /** The pack (GET /v1/pack `pack`), read on every tick so the switch takes effect without a restart. Default: none read, switch on. A failure keeps the switch on and is logged once. */
  readPack?: () => Promise<unknown>;
  /** Gap between ticks, ms (default one hour). */
  intervalMs?: number;
  now?: () => Date;
}

export interface UsagePoster {
  /** Post every day that needs it, now. Resolves to the days posted. Never rejects. */
  tick(): Promise<string[]>;
  /** Tick now, then every interval. */
  start(): void;
  stop(): Promise<void>;
}

type State = { days: Record<string, string> };

function readState(file: string): State {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<State>;
    if (raw.days && typeof raw.days === "object") return { days: raw.days };
  } catch {
    /* none yet, or unreadable: every day counts as unposted */
  }
  return { days: {} };
}

function writeState(file: string, state: State): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = join(dirname(file), `.usage-posted.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(state));
  renameSync(tmp, file);
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([
    p,
    new Promise<never>((_, rej) => {
      t = setTimeout(() => rej(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(t));
}

function ordered(rows: MachineRow[]): MachineRow[] {
  const key = (r: MachineRow) => JSON.stringify([r.wolf, r.workspace, r.step, r.item, r.model]);
  return rows
    .map(({ wolf, workspace, step, item, model, calls, input, output, cacheRead, cacheWrite, apiUsd, notionalUsd, otherUsd, unpriced }) => ({
      ...{
        wolf,
        ...(workspace ? { workspace } : {}),
        step,
        ...(item ? { item } : {}),
        ...(model ? { model } : {}),
      },
      ...{
        calls,
        input,
        output,
        cacheRead,
        cacheWrite,
        apiUsd,
        notionalUsd,
        otherUsd,
        unpriced,
      },
    }))
    .sort((a, b) => (key(a) < key(b) ? -1 : 1));
}

const digest = (rows: unknown): string => createHash("sha256").update(JSON.stringify(rows)).digest("hex").slice(0, 16);

export function createUsagePoster(o: UsagePosterOptions): UsagePoster {
  let packWarned = false;
  async function enabled(): Promise<boolean> {
    if (!o.readPack) return true;
    try {
      return hubSummariesEnabled(await o.readPack(), o.machine);
    } catch (e) {
      if (!packWarned) o.log(`[workerd] usage: cannot read the pack, hub summaries stay on: ${e instanceof Error ? e.message : String(e)}`);
      packWarned = true;
      return true;
    }
  }
  const now = o.now ?? (() => new Date());
  const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let timer: ReturnType<typeof setInterval> | undefined;
  let running: Promise<string[]> | undefined;

  async function pass(): Promise<string[]> {
    const posted: string[] = [];
    if (!(await enabled())) return posted;
    try {
      const today = now().toISOString().slice(0, 10);
      const ledger = summarizeMachineDays(readLedger(o.ledgerDir, undefined, o.priceOverride), o.machine);
      const cacheDir = join(dirname(o.stateFile), "usage-wolves");
      const days = o.wolves
        ? await mergeWolfDays(ledger, {
            wolves: o.wolves,
            machine: o.machine,
            cacheDir,
            timeoutMs: o.wolfTimeoutMs ?? o.timeoutMs ?? 30_000,
            log: o.log,
          })
        : ledger;
      const state = readState(o.stateFile);
      for (const [day, unordered] of [...days].sort(([a], [b]) => a.localeCompare(b))) {
        const rows = ordered(unordered);
        const d = digest(rows);
        if (day !== today && state.days[day] === d) continue;
        try {
          await withTimeout(o.client.usage.record({ body: { machine: o.machine, day, rows } }), timeoutMs, `post for ${day} timed out after ${timeoutMs} ms`);
          state.days[day] = d;
          posted.push(day);
          writeState(o.stateFile, state);
        } catch (e) {
          o.log(`[workerd] usage: post for ${day} failed, will retry: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    } catch (e) {
      o.log(`[workerd] usage: summary pass failed, will retry: ${e instanceof Error ? e.message : String(e)}`);
    }
    return posted;
  }

  const tick = (): Promise<string[]> => {
    o.onTick?.().catch(() => undefined);
    return (running ??= pass().finally(() => {
      running = undefined;
    }));
  };

  return {
    tick,
    start() {
      if (timer) return;
      void tick();
      timer = setInterval(() => void tick(), o.intervalMs ?? 3_600_000);
      timer.unref?.();
    },
    async stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
      // bounded: a pass stuck on an unreachable hub must not hold workerd's shutdown
      if (running) await withTimeout(running, timeoutMs, "usage poster stop timed out").catch(() => undefined);
    },
  };
}
