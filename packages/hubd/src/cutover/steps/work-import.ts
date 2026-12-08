import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatReport, importWork } from "../../work-import.js";
import type { CutoverContext, CutoverStep } from "../types.js";

const marker = (c: CutoverContext) => join(c.backupDir, "work-import.json");
const epochOf = (c: CutoverContext) => {
  try {
    return readFileSync(join(c.hubData, "work-epoch"), "utf8").trim();
  } catch {
    return null;
  }
};
/** Flags, else the legacy copy kept inside the hub data dir: `<hubData>/legacy/domains` and `<hubData>/legacy/ledger.jsonl`. */
const source = (c: CutoverContext) => {
  const o = c.options ?? {};
  if (o.workFromDomains && o.workFromLedger) return { fromDomains: o.workFromDomains, fromLedger: o.workFromLedger };
  const d = join(c.hubData, "legacy", "domains");
  const l = join(c.hubData, "legacy", "ledger.jsonl");
  return existsSync(d) && existsSync(l) ? { fromDomains: d, fromLedger: l } : undefined;
};
/** Same format and place as workEpoch() in work-reads.ts: 8 hex chars in <dataDir>/work-epoch. A new one, never equal to the old. */
function regenerateEpoch(c: CutoverContext, old: string | null): string {
  let e: string;
  do e = randomBytes(4).toString("hex");
  while (e === old);
  writeFileSync(join(c.hubData, "work-epoch"), e + "\n");
  return e;
}

/** Merge the legacy work source into the hub ledger (hub stopped): dry run first, refuse on skipped files, then apply, append-only. */
export const workImport: CutoverStep = {
  name: "work-import",
  check: (ctx) => {
    if (existsSync(marker(ctx))) return { state: "done", detail: "import marker present" };
    if (!source(ctx)) {
      if (ctx.options?.skipWorkImport) return { state: "done", detail: "skipped (--skip-work-import)" };
      throw new Error("no legacy work source: pass --work-from-domains and --work-from-ledger, put it in <hub-data>/legacy/{domains,ledger.jsonl}, or pass --skip-work-import");
    }
    return { state: "pending" };
  },
  plan: (ctx) => {
    const s = source(ctx)!;
    const r = importWork({ ...s, dataDir: ctx.hubData, dryRun: true, ...(ctx.options?.workDomains ? { domains: ctx.options.workDomains } : {}), warn: () => {} });
    return formatReport(r);
  },
  run: async (ctx) => {
    const s = source(ctx)!;
    const domains = ctx.options?.workDomains ? { domains: ctx.options.workDomains } : {};
    const dry = importWork({ ...s, dataDir: ctx.hubData, dryRun: true, ...domains, warn: () => {} });
    if (dry.skippedFiles.length) throw new Error(`work-import dry run skipped ${dry.skippedFiles.length} file(s): ${dry.skippedFiles.slice(0, 5).join(", ")}; fix them first`);
    const before = epochOf(ctx);
    const r = importWork({ ...s, dataDir: ctx.hubData, ...domains });
    const after = regenerateEpoch(ctx, before);
    writeFileSync(marker(ctx), JSON.stringify({ at: new Date().toISOString(), epochBefore: before, epochAfter: after, eventsAppended: r.eventsToAppend, filesAdded: r.filesToAdd.length, filesUpdated: r.filesToUpdate.length }, null, 2) + "\n", { flag: "wx" });
  },
};
