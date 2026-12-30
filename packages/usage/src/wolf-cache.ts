import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MachineRow, WolfUsage } from "./wolf-summary.js";

export interface WolfUsageSource {
  names(): string[];
  usage(wolf: string): Promise<WolfUsage>;
}

type Days = Record<string, MachineRow[]>;

const calls = (rows: MachineRow[] = []): number => rows.reduce((n, r) => n + r.calls, 0);

const fuller = (a: MachineRow[], b: MachineRow[] | undefined): MachineRow[] => (b && calls(b) > calls(a) ? b : a);

function readCache(file: string, machine: string): Days {
  try {
    const c = JSON.parse(readFileSync(file, "utf8")) as {
      machine?: string;
      days?: Days;
    };
    return c.machine === machine && c.days ? c.days : {};
  } catch {
    return {};
  }
}

export async function mergeWolfDays(
  ledger: Map<string, MachineRow[]>,
  o: {
    wolves: WolfUsageSource;
    machine: string;
    cacheDir: string;
    timeoutMs: number;
    log: (line: string) => void;
  },
): Promise<Map<string, MachineRow[]>> {
  const fileOf = (wolf: string) => join(o.cacheDir, `${encodeURIComponent(wolf)}.json`);
  await Promise.all(
    o.wolves.names().map(async (wolf) => {
      try {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const answer = await Promise.race([
          o.wolves.usage(wolf),
          new Promise<never>((_, rej) => (timer = setTimeout(() => rej(new Error("timed out")), o.timeoutMs))),
        ]).finally(() => clearTimeout(timer));
        if (answer.machine !== o.machine) throw new Error("answered for another machine");
        const days = readCache(fileOf(wolf), o.machine);
        for (const { day, rows } of answer.days)
          days[day] = fuller(
            rows.filter((r) => r.wolf === wolf),
            days[day],
          );
        mkdirSync(o.cacheDir, { recursive: true });
        writeFileSync(`${fileOf(wolf)}.tmp`, JSON.stringify({ machine: o.machine, days }));
        renameSync(`${fileOf(wolf)}.tmp`, fileOf(wolf));
      } catch (e) {
        o.log(`[workerd] usage: no totals from ${wolf}, using what is kept: ${e instanceof Error ? e.message : String(e)}`);
      }
    }),
  );

  const out = new Map(ledger);
  let files: string[] = [];
  try {
    files = readdirSync(o.cacheDir).filter((f) => f.endsWith(".json"));
  } catch {}
  for (const f of files) {
    const wolf = decodeURIComponent(f.slice(0, -".json".length));
    for (const [day, rows] of Object.entries(readCache(join(o.cacheDir, f), o.machine))) {
      if (!rows.length) continue;
      const all = out.get(day) ?? [];
      const inLedger = all.filter((r) => r.wolf === wolf);
      out.set(day, [...all.filter((r) => r.wolf !== wolf), ...fuller(rows, inLedger)]);
    }
  }
  return out;
}
