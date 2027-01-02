import { readFile, stat } from "node:fs/promises";
import type { CostSums, ThreadCostSplit } from "@wolfpack/protocol";
import { childLinksFile, type ChildLink } from "../../children/store/child-links.js";
import { usage } from "../../adapters/usage.js";
import type { UsageEvent } from "../../ports/usage.js";

export interface SplitOptions {
  wolf: string;
  den: string;
  machine: string;
  timeZone: string;
  now?: () => Date;
}

interface Slice {
  day: string;
  item: string | undefined;
  sums: CostSums;
}
interface Bucket {
  session: string | undefined;
  thread: string | undefined;
  since: string;
  slices: Map<string, Slice>;
}

const zero = (): CostSums => ({
  calls: 0,
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  apiUsd: 0,
  notionalUsd: 0,
  otherUsd: 0,
  unpriced: 0,
});

function plus(into: CostSums, s: CostSums): CostSums {
  for (const k of Object.keys(into) as (keyof CostSums)[]) into[k] += s[k];
  return into;
}

function grow<K>(map: Map<K, CostSums>, key: K, s: CostSums): void {
  map.set(key, plus(map.get(key) ?? zero(), s));
}

function dayFormatter(timeZone: string): Intl.DateTimeFormat {
  const parts = { year: "numeric", month: "2-digit", day: "2-digit" } as const;
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, ...parts });
  } catch {
    console.warn(`cost split: invalid time zone "${timeZone}", using the host's`);
    return new Intl.DateTimeFormat("en-CA", parts);
  }
}

interface Loaded<T> {
  value: Record<string, T>;
  unreadable: boolean;
}

function jsonFile<T>(file: string): () => Promise<Loaded<T>> {
  let key = "";
  let value: Record<string, T> = {};
  return async () => {
    try {
      const st = await stat(file, { bigint: true });
      const next = `${st.ino}:${st.size}:${st.mtimeNs}`;
      if (next !== key) {
        value = JSON.parse(await readFile(file, "utf8")) as Record<string, T>;
        key = next;
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { value: {}, unreadable: false };
      return { value, unreadable: true };
    }
    return { value, unreadable: false };
  };
}

export class CostSplit {
  private readonly buckets = new Map<string, Bucket>();
  private readonly dayFormat: Intl.DateTimeFormat;
  private readonly days = new Map<number, string>();
  private readonly links: () => Promise<Loaded<ChildLink>>;
  private readonly convThreads: () => Promise<Loaded<string>>;

  constructor(private readonly o: SplitOptions) {
    this.dayFormat = dayFormatter(o.timeZone);
    this.links = jsonFile(childLinksFile(o.den));
    this.convThreads = jsonFile(usage().convThreadsFile(o.den));
  }

  clear(): void {
    this.buckets.clear();
  }

  private dayOf(ts: string): string {
    const quarter = Math.floor(Date.parse(ts) / 900_000);
    if (Number.isNaN(quarter)) return "";
    let day = this.days.get(quarter);
    if (day === undefined) this.days.set(quarter, (day = this.dayFormat.format(quarter * 900_000)));
    return day;
  }

  add(e: UsageEvent): void {
    if (e.wolf !== this.o.wolf) return;
    const session = e.machine === undefined || e.machine === this.o.machine ? e.session : undefined;
    if (!session && !e.thread) return;
    const key = `${session ?? ""}\n${e.thread ?? ""}`;
    let b = this.buckets.get(key);
    if (!b) this.buckets.set(key, (b = { session, thread: e.thread, since: e.ts, slices: new Map() }));
    if (e.ts < b.since) b.since = e.ts;
    const day = this.dayOf(e.ts);
    const sliceKey = `${day}\n${e.item ?? ""}`;
    let slice = b.slices.get(sliceKey);
    if (!slice) b.slices.set(sliceKey, (slice = { day, item: e.item, sums: zero() }));
    const s = slice.sums;
    s.calls += 1;
    s.input += e.input;
    s.output += e.output;
    s.cacheRead += e.cacheRead;
    s.cacheWrite += e.cacheWrite;
    if (e.costUsd === undefined) s.unpriced += 1;
    else if (e.billing === "api") s.apiUsd += e.costUsd;
    else if (e.billing === "subscription") s.notionalUsd += e.costUsd;
    else s.otherUsd += e.costUsd;
  }

  async get(threadId: string, workItemId: string | undefined, partial: boolean): Promise<ThreadCostSplit> {
    const [linksFile, convFile] = await Promise.all([this.links(), this.convThreads()]);
    const links = linksFile.value;
    const convThreads = convFile.value;
    const byId = new Map(Object.values(links).map((l) => [l.id, l]));
    const chain = (id: string): string[] => {
      const out = [id];
      for (let p = byId.get(id)?.parent; p && !out.includes(p); p = byId.get(p)?.parent) out.push(p);
      return out;
    };
    const total = zero();
    const own = zero();
    const features = zero();
    const helpers = new Map<string, CostSums>();
    for (const id of byId.keys()) if (id !== threadId && chain(id).includes(threadId)) helpers.set(id, zero());
    const tasks = new Map<string | null, CostSums>();
    const days = new Map<string, CostSums>();
    const isHome = threadId === `${this.o.wolf}/home`;
    let since: string | undefined;

    for (const b of this.buckets.values()) {
      const direct = (b.session ? links[b.session]?.id : undefined) ?? b.thread ?? (b.session ? convThreads[b.session] : undefined);
      if (!direct) continue;
      const up = chain(direct);
      if (!up.includes(threadId)) {
        if (isHome && up.at(-1)!.startsWith(`${this.o.wolf}/feature-`)) for (const s of b.slices.values()) plus(features, s.sums);
        continue;
      }
      if (!since || b.since < since) since = b.since;
      const helper = direct === threadId ? undefined : byId.get(direct);
      for (const s of b.slices.values()) {
        plus(total, s.sums);
        plus(helper ? helpers.get(direct)! : own, s.sums);
        const item = helper?.taskId ?? s.item;
        grow(tasks, item && item !== workItemId ? item : null, s.sums);
        if (s.day) grow(days, s.day, s.sums);
      }
    }

    const agents = new Map<string, { count: number; sums: CostSums }>();
    for (const [id, sums] of helpers) {
      const agent = byId.get(id)!.agent;
      const a = agents.get(agent) ?? { count: 0, sums: zero() };
      a.count += 1;
      plus(a.sums, sums);
      agents.set(agent, a);
    }
    const moneyKinds = (["apiUsd", "notionalUsd", "otherUsd"] as const).filter((k) => [...helpers.values()].some((s) => s[k] > 0));
    const rank = moneyKinds.length === 1 ? moneyKinds[0]! : "output";
    return {
      total,
      own,
      helperCount: helpers.size,
      byAgent: [...agents].map(([agent, a]) => ({ agent, ...a })).sort((a, b) => a.agent.localeCompare(b.agent)),
      byTask: [...tasks].map(([taskId, sums]) => ({ taskId, sums })).sort((a, b) => (a.taskId ?? "").localeCompare(b.taskId ?? "")),
      today: this.dayFormat.format((this.o.now ?? (() => new Date()))()),
      byDay: [...days]
        .map(([day, sums]) => ({ day, sums }))
        .sort((a, b) => b.day.localeCompare(a.day))
        .slice(0, 10),
      topHelpers: [...helpers]
        .filter(([, sums]) => sums.calls > 0)
        .sort(([, a], [, b]) => b[rank] - a[rank] || b.output - a.output)
        .slice(0, 5)
        .map(([id, sums]) => {
          const { agent, name, taskId } = byId.get(id)!;
          return { id, ...(name ? { name } : {}), agent, ...(taskId ? { taskId } : {}), sums };
        }),
      ...(isHome ? { featureThreads: features } : {}),
      partial: partial || linksFile.unreadable || convFile.unreadable,
      ...(since ? { since } : {}),
    };
  }
}
