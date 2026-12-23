/**
 * Feeds the usage ledger (~/.wolfpack/usage) from the running wolf. Since wolfd replaced the pi launcher
 * nothing else did, so the ledger stopped growing (work-wolfpack-2lGbN3k). `trigger()` is called after every
 * finished turn; it debounces (trailing) and runs one fire-and-forget ingest of this wolf's den.
 * The ingest honours the ledger's .ingest.lock, so a concurrent `wolfpack usage` is safe.
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { appendIngestLog, ingestUsage } from "./ingest.js";
import { defaultLedgerDir } from "./ledger.js";
import { loadPriceOverride, type PriceTable } from "./price-table.js";
import type { UsageEvent } from "./usage-log.js";

/**
 * The pack's `usage.prices`, which workerd (the only process with hub access) hands to each wolfd as JSON in WOLFPACK_USAGE_PRICES.
 * Absent = no override; an unreadable value is logged and ignored, never fatal (the wolf must still start).
 */
export function priceOverrideFromEnv(env: NodeJS.ProcessEnv, log: (line: string) => void): PriceTable | undefined {
  const raw = env.WOLFPACK_USAGE_PRICES?.trim();
  if (!raw) return undefined;
  try {
    return loadPriceOverride(JSON.parse(raw));
  } catch (e) {
    log(`usage: ignoring the pack price override: ${e instanceof Error ? e.message : String(e)}`);
    return undefined;
  }
}

export interface UsageIngestCall {
  den: string;
  wolf: string;
  ledgerDir: string;
}

/** Where this wolf's legacy sources live: pi session files at <wolvesRoot>/local/<wolf>, mirrored stores at <wolvesRoot>/<host>/<wolf>. */
export interface UsageBackfillSource {
  wolvesRoot: string;
  /** Mirrored VPS hosts to look in (the local host is never listed). */
  hosts: string[];
  localHost?: string;
}

/**
 * The mirrored hosts under <wolvesRoot>. The old CLI took an explicit configured host list; each host was then read as
 * <host>/<wolf>/den (collect.ts). Here a dir counts only when it has that layout (some <wolf>/den inside) and is not
 * `local`, a dot dir, a `_`-prefixed dir or an `*.archived*` dir.
 */
export function mirroredHosts(wolvesRoot: string): string[] {
  const dirs = (p: string) =>
    readdirSync(p, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  try {
    return dirs(wolvesRoot)
      .filter((h) => h !== "local" && !h.startsWith(".") && !h.startsWith("_") && !h.includes(".archived"))
      .filter((h) => {
        try {
          return dirs(join(wolvesRoot, h)).some((w) => existsSync(join(wolvesRoot, h, w, "den")));
        } catch {
          return false;
        }
      })
      .sort();
  } catch {
    return [];
  }
}

export interface UsageIngesterOptions {
  den: string;
  wolf: string;
  host?: string;
  /** Default 5000. */
  debounceMs?: number;
  ledgerDir?: string;
  /** Where usage-ingest.log is appended (default ~/.wolfpack/logs). */
  logDir?: string;
  /** Turn-boundary stamp applied to each new row (stamp.ts). */
  stamp?: (e: UsageEvent) => UsageEvent;
  /** Default: the engine's ingestUsage scoped to this den. */
  ingest?: (call: UsageIngestCall) => Promise<unknown>;
  /** Pack-level price override (loadPriceOverride(pack usage.prices)); default none. */
  priceOverride?: PriceTable;
  /**
   * Backfill (F10-5): the legacy readers (pi sessions, mirrored stores), filtered to this wolf. wolfd is the only process that runs them:
   * once at start() and then at most every backfillIntervalMs (default one hour) on a turn, never on every turn. Absent = no backfill.
   */
  backfill?: UsageBackfillSource;
  backfillIntervalMs?: number;
  /** Default: ingestUsage over the backfill sources, filtered to this wolf. */
  runBackfill?: (call: UsageBackfillSource & { wolf: string; ledgerDir: string }) => Promise<unknown>;
  now?: () => number;
  /** Called after each ingest run that did not throw (the thread cost totals read the rows it appended). Must not throw. */
  onIngested?: () => void | Promise<void>;
  log: (line: string) => void;
}

export interface UsageIngester {
  /** Run the backfill now (fire-and-forget). Call once when wolfd starts. */
  start(): void;
  trigger(): void;
  stop(): void;
}

export function createUsageIngester(o: UsageIngesterOptions): UsageIngester {
  const ledgerDir = o.ledgerDir ?? defaultLedgerDir();
  const run =
    o.ingest ??
    ((c: UsageIngestCall) =>
      ingestUsage({
        ledgerDir: c.ledgerDir,
        wolvesRoot: "",
        hosts: [],
        dens: [{ den: c.den, wolf: c.wolf, host: o.host ?? "local" }],
        priceOverride: o.priceOverride,
        ...(o.stamp ? { stamp: o.stamp } : {}),
      }));
  const now = o.now ?? Date.now;
  const runBackfill =
    o.runBackfill ??
    ((c: UsageBackfillSource & { wolf: string; ledgerDir: string }) =>
      ingestUsage({
        ledgerDir: c.ledgerDir,
        wolvesRoot: c.wolvesRoot,
        hosts: c.hosts,
        localHost: c.localHost,
        wolf: c.wolf,
        priceOverride: o.priceOverride,
        ...(o.stamp ? { stamp: o.stamp } : {}),
      }));
  let lastBackfill: number | undefined;
  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let again = false;
  let stopped = false;
  let lastError: string | undefined;

  const fire = async (): Promise<void> => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      const r = await run({ den: o.den, wolf: o.wolf, ledgerDir });
      if ((r as { locked?: boolean } | undefined)?.locked) appendIngestLog(`wolfd ${o.wolf}: locked, skipped`, o.logDir);
      lastError = undefined;
      try {
        await o.onIngested?.();
      } catch {
        /* the totals catch up on the next ingest */
      }
      if (o.backfill && (lastBackfill === undefined || now() - lastBackfill >= (o.backfillIntervalMs ?? 3_600_000))) {
        lastBackfill = now();
        await runBackfill({ ...o.backfill, wolf: o.wolf, ledgerDir });
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg !== lastError) {
        o.log(`usage ingest failed: ${msg}`); // once per distinct error, never into the turn
        appendIngestLog(`wolfd ${o.wolf}: ${msg}`, o.logDir);
      }
      lastError = msg;
    } finally {
      running = false;
      if (again && !stopped) {
        again = false;
        void fire();
      }
    }
  };

  return {
    start() {
      if (!stopped && o.backfill) void fire(); // without a backfill the first ingest is the first finished turn
    },
    trigger() {
      if (stopped) return;
      clearTimeout(timer);
      timer = setTimeout(() => void fire(), o.debounceMs ?? 5000);
      timer.unref?.();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
