import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import type { PriceTable } from "./price-table.js";
import { summarizeMachineDays, type SummaryRow } from "./summary.js";
import { parseUsageEvent, type UsageEvent } from "./usage-log.js";

export type MachineRow = Omit<SummaryRow, "day" | "machine">;

export interface WolfUsage {
  machine: string;
  days: { day: string; rows: MachineRow[] }[];
}

export async function summarizeWolfDays(
  ledgerDir: string,
  o: {
    wolf: string;
    machine: string;
    ownMachine?: string;
    priceOverride?: PriceTable;
  },
): Promise<WolfUsage> {
  const days: WolfUsage["days"] = [];
  const files = await fs.promises.readdir(ledgerDir).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return [];
    throw e;
  });
  for (const f of files.filter((n) => /^\d{4}-\d{2}\.jsonl$/.test(n)).sort()) {
    const events: UsageEvent[] = [];
    const lines = readline.createInterface({
      input: fs.createReadStream(path.join(ledgerDir, f), "utf8"),
      crlfDelay: Infinity,
    });
    for await (const line of lines) {
      if (!line.trim()) continue;
      try {
        const e = parseUsageEvent(JSON.parse(line), o.priceOverride);
        if (e?.wolf === o.wolf) events.push(e.machine === o.ownMachine ? { ...e, machine: o.machine } : e);
      } catch {}
    }
    for (const [day, rows] of summarizeMachineDays(events, o.machine)) days.push({ day, rows });
  }
  return { machine: o.machine, days };
}
