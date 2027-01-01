/**
 * Hub usage summaries (10-usage §7, §8): POST /v1/usage, GET /v1/usage, GET /v1/usage/stats.
 *
 * Storage: <usageDir>/<YYYY-MM-DD>.json, one file per UTC day: {v:1, day, machines: {<machine>: {postedAt, rows}}}.
 * A post replaces `machines[<machine>]` of that day (idempotent per machine and day). Writes are serialized and atomic.
 *
 * All-local (`localLedgerDir` set): the hub also reads this machine's own ledger, turned into the same rows on the fly.
 * Rule: a local ledger (machine, day) is used only when no stored summary exists for that (machine, day); a stored summary
 * replaces the local rows of that machine and day, so nothing counts twice. Events without a `machine` stamp count as
 * `localMachine`.
 */
import { join } from "node:path";
import {
  UsageSummaryBodySchema,
  UsageSummaryRowSchema,
  type UsageStats,
  type UsageStatsQuery,
  type UsageSummaryBody,
  type UsageSummaryRow,
} from "@wolfpack/protocol";
import { loadPriceOverride, readLedger, summarizeEvents, type PriceTable } from "@wolfpack/usage";
import { HubError } from "../../server/errors.js";
import { createTextFilePort, type TextFilePort } from "../../ports/text-file.js";
import { resolveProjects, type WorkItemsOf } from "./usage-projects.js";

type Measures = Pick<UsageSummaryRow, "calls" | "input" | "output" | "cacheRead" | "cacheWrite" | "apiUsd" | "notionalUsd" | "otherUsd" | "unpriced">;
const zero = (): Measures => ({ calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, apiUsd: 0, notionalUsd: 0, otherUsd: 0, unpriced: 0 });
const NONE = "(none)";
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.json$/;

export interface UsageFilters {
  since?: string;
  until?: string;
  wolf?: string;
  machine?: string;
  workspace?: string;
  item?: string;
  step?: string;
}

export interface UsageStoreOptions {
  usageDir: string;
  /** All-local hub: the machine's own ledger directory (e.g. ~/.wolfpack/usage). Unset = stored summaries only. */
  localLedgerDir?: string;
  /** Machine id for ledger rows with no `machine` stamp. Default "local". */
  localMachine?: string;
  /** The pack's `usage.prices`, for restated local rows. */
  localPrices?: () => Promise<unknown>;
}

/** One code-unit order for sorting and for the cursor comparison. */
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const rowKey = (r: UsageSummaryRow): string => [r.day, r.machine, r.wolf, r.workspace ?? "", r.step, r.item ?? "", r.model ?? ""].join("\u0001");

export function createUsageStore(opts: UsageStoreOptions, deps: { text?: TextFilePort } = {}) {
  const text = deps.text ?? createTextFilePort();
  const localMachine = opts.localMachine ?? "local";
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => undefined);
    return next;
  };
  const fileOf = (day: string) => join(opts.usageDir, `${day}.json`);

  type DayMachines = Record<string, { postedAt: string; rows: UsageSummaryRow[] }>;
  /** Reads one day. Missing file = {}. An unreadable file throws (callers decide: reads skip it, a post refuses). */
  async function readDayStrict(day: string): Promise<DayMachines> {
    const raw = await text.read(fileOf(day));
    if (raw === undefined) return {};
    const parsed = JSON.parse(raw) as { machines?: DayMachines };
    if (!parsed || typeof parsed !== "object" || (parsed.machines !== undefined && (typeof parsed.machines !== "object" || parsed.machines === null)))
      throw new Error("malformed usage day file");
    return parsed.machines ?? {};
  }
  async function readDay(day: string): Promise<DayMachines> {
    try {
      return await readDayStrict(day);
    } catch (e) {
      console.error(`hubd: usage day ${day} unreadable, skipped: ${(e as Error).message}`);
      return {};
    }
  }

  async function days(f: UsageFilters): Promise<string[]> {
    const names = await text.list(opts.usageDir); // no summaries yet = []
    return names
      .map((n) => DAY_FILE.exec(n)?.[1])
      .filter((d): d is string => !!d && (!f.since || d >= f.since) && (!f.until || d <= f.until))
      .sort();
  }

  const matches = (r: UsageSummaryRow, f: UsageFilters): boolean =>
    (!f.since || r.day >= f.since) &&
    (!f.until || r.day <= f.until) &&
    (!f.wolf || r.wolf === f.wolf) &&
    (!f.machine || r.machine === f.machine) &&
    (!f.workspace || r.workspace === f.workspace) &&
    (!f.item || r.item === f.item) &&
    (!f.step || r.step === f.step);

  /** An unreadable pack or table means the shipped prices: the report still answers. */
  async function localOverride(): Promise<PriceTable | undefined> {
    try {
      return loadPriceOverride(await opts.localPrices?.());
    } catch {
      return undefined;
    }
  }

  /** Every row matching the filters: stored summaries, plus local ledger rows for (machine, day) pairs with no stored summary. */
  async function rows(f: UsageFilters): Promise<UsageSummaryRow[]> {
    const out: UsageSummaryRow[] = [];
    const stored = new Set<string>();
    for (const day of await days({})) {
      for (const [machine, s] of Object.entries(await readDay(day))) {
        stored.add(`${machine}\u0001${day}`);
        for (const r of s.rows) if (matches(r, f)) out.push(r);
      }
    }
    if (opts.localLedgerDir) {
      const since = f.since ? new Date(`${f.since}T00:00:00Z`) : undefined;
      const local: UsageSummaryRow[] = summarizeEvents(readLedger(opts.localLedgerDir, since, await localOverride()), localMachine);
      for (const r of local) if (!stored.has(`${r.machine}\u0001${r.day}`) && matches(r, f)) out.push(r);
    }
    return out.sort((a, b) => cmp(rowKey(a), rowKey(b)));
  }

  return {
    /** Replace the (machine, day) summary. Returns the row count and whether it replaced one. */
    post(body: UsageSummaryBody, now: Date = new Date()): Promise<{ rows: number; replaced: boolean }> {
      const parsed = UsageSummaryBodySchema.parse(body);
      return serial(async () => {
        await text.ensureDir(opts.usageDir);
        let machines: DayMachines;
        try {
          machines = await readDayStrict(parsed.day);
        } catch (e) {
          // Never overwrite other machines' summaries with a fresh file: set the bad one aside and refuse this post.
          const aside = `${fileOf(parsed.day)}.corrupt-${now.getTime()}`;
          await text.rename(fileOf(parsed.day), aside).catch(() => undefined);
          throw new HubError("conflict", `usage day ${parsed.day} was unreadable and has been set aside; post again (${(e as Error).message})`);
        }
        const replaced = parsed.machine in machines;
        // Rows of one post merge on their key: a sender that lists a group twice is added up, never double-stored.
        const merged = new Map<string, UsageSummaryRow>();
        for (const r of parsed.rows) {
          const row: UsageSummaryRow = { day: parsed.day, machine: parsed.machine, ...r };
          const k = rowKey(row);
          const have = merged.get(k);
          if (!have) merged.set(k, row);
          else for (const m of Object.keys(zero()) as (keyof Measures)[]) have[m] += row[m];
        }
        machines[parsed.machine] = { postedAt: now.toISOString(), rows: [...merged.values()] };
        await text.writeAtomic(fileOf(parsed.day), JSON.stringify({ v: 1, day: parsed.day, machines }));
        return { rows: merged.size, replaced };
      });
    },

    async list(f: UsageFilters, limit: number, cursor?: string): Promise<{ items: UsageSummaryRow[]; next: string | null }> {
      let after: string | undefined;
      if (cursor !== undefined) {
        after = Buffer.from(cursor, "base64url").toString("utf8");
        if (!after.includes("\u0001")) throw new HubError("invalid_request", "invalid cursor");
      }
      const all = (await rows(f)).filter((r) => after === undefined || rowKey(r) > after);
      const items = all.slice(0, limit).map((r) => UsageSummaryRowSchema.parse(r));
      const next = all.length > limit ? Buffer.from(rowKey(items[items.length - 1]!), "utf8").toString("base64url") : null;
      return { items, next };
    },

    async stats(q: UsageStatsQuery, workItems: WorkItemsOf): Promise<UsageStats> {
      const { by, ...f } = q;
      const matched = await rows(f);
      const projects =
        by === "project"
          ? await resolveProjects(
              matched.map((r) => r.item ?? ""),
              workItems,
            )
          : undefined;
      const groups = new Map<string, Measures>();
      const total = zero();
      for (const r of matched) {
        const key = by === "day" ? r.day : by === "project" ? (projects!.get(r.item ?? "")?.id ?? NONE) : (r[by] ?? NONE);
        let g = groups.get(key);
        if (!g) groups.set(key, (g = zero()));
        for (const m of Object.keys(total) as (keyof Measures)[]) {
          g[m] += r[m];
          total[m] += r[m];
        }
      }
      const titles = projects && new Map([...projects.values()].map((p) => [p.id, p.title]));
      return {
        by,
        groups: [...groups].sort(([a], [b]) => cmp(a, b)).map(([key, m]) => ({ key, ...(titles ? { title: titles.get(key) ?? null } : {}), ...m })),
        total,
      };
    },
  };
}
