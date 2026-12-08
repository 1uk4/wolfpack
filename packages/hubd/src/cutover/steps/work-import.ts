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
const source = (c: CutoverContext) => (c.options?.workFromDomains && c.options.workFromLedger ? { fromDomains: c.options.workFromDomains, fromLedger: c.options.workFromLedger } : undefined);

/** Merge the legacy work source into the hub ledger (hub stopped): dry run first, refuse on skipped files, then apply, append-only. */
export const workImport: CutoverStep = {
  name: "work-import",
  check: (ctx) => {
    if (existsSync(marker(ctx))) return { state: "done", detail: "import marker present" };
    if (!source(ctx)) return { state: "done", detail: "no legacy source given (--work-from-domains/--work-from-ledger): nothing imported" };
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
    writeFileSync(marker(ctx), JSON.stringify({ at: new Date().toISOString(), epochBefore: before, epochAfter: epochOf(ctx), eventsAppended: r.eventsToAppend, filesAdded: r.filesToAdd.length, filesUpdated: r.filesToUpdate.length }, null, 2) + "\n", { flag: "wx" });
  },
};
