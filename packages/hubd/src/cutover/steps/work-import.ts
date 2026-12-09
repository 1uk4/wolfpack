import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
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
/**
 * Flags, else the old hub's own layout, in place: `<hubData>/kb/base/domains` and `<hubData>/ledger/work-events.jsonl` (older name:
 * `events.jsonl`). With source == target, files are byte-equal (untouched), the ledger merge appends nothing, and the seed step adds
 * events for file-only items; a rerun adds nothing.
 */
const source = (c: CutoverContext) => {
  const o = c.options ?? {};
  if (o.workFromDomains && o.workFromLedger) return { fromDomains: o.workFromDomains, fromLedger: o.workFromLedger };
  const d = join(c.hubData, "kb", "base", "domains");
  const l = [join(c.hubData, "ledger", "work-events.jsonl"), join(c.hubData, "ledger", "events.jsonl")].find((f) => existsSync(f));
  return existsSync(d) && l ? { fromDomains: d, fromLedger: l } : undefined;
};
/** --work-domains, else every domain dir of the source that has a work dir (the importer's own default is a fixed pair, which would silently skip other domains). */
const domainOpt = (c: CutoverContext, fromDomains: string): { domains?: string[] } => {
  if (c.options?.workDomains) return { domains: c.options.workDomains };
  const found = readdirSync(fromDomains).filter((d) => !d.startsWith(".") && existsSync(join(fromDomains, d, "work"))).sort();
  return found.length ? { domains: found } : {};
};
/** One line: chosen domains with work-file counts, then the dry-run counts that matter (files to seed, events to append, skipped, Inbox containers). */
function summary(fromDomains: string, domains: string[] | undefined, r: ReturnType<typeof importWork>): string {
  const per = r.domains.map((d) => {
    const dir = join(fromDomains, d, "work");
    return `${d} ${existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")).length : 0}`;
  });
  const seed = Object.values(r.seedItems).reduce((a, b) => a + b, 0);
  return `domains [${r.domains.join(",")}]${domains ? "" : " (all source domains)"}; work files: ${per.join(", ")}; file-only items to seed: ${seed}; events to append: ${r.eventsToAppend}; skipped files: ${r.skippedFiles.length}; Inbox containers: ${r.inboxContainers.length}`;
}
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
      throw new Error("no legacy work source: pass --work-from-domains and --work-from-ledger, expected the old layout in <hub-data> (kb/base/domains and ledger/work-events.jsonl), or pass --skip-work-import");
    }
    return { state: "pending" };
  },
  plan: (ctx) => {
    const s = source(ctx)!;
    // Plan writes nothing into the hub data dir: the dropped-rows list goes to an os temp dir, whose path is printed.
    const droppedReportDir = mkdtempSync(join(tmpdir(), "work-import-plan-"));
    const r = importWork({ ...s, dataDir: ctx.hubData, dryRun: true, droppedReportDir, ...domainOpt(ctx, s.fromDomains), warn: () => {} });
    return [summary(s.fromDomains, ctx.options?.workDomains, r), ...formatReport(r), `dropped-rows report dir (outside the hub data dir): ${droppedReportDir}`];
  },
  run: async (ctx) => {
    const s = source(ctx)!;
    const domains = domainOpt(ctx, s.fromDomains);
    const dry = importWork({ ...s, dataDir: ctx.hubData, dryRun: true, droppedReportDir: ctx.backupDir, ...domains, warn: () => {} });
    ctx.log(`work-import: ${summary(s.fromDomains, ctx.options?.workDomains, dry)}`);
    if (dry.skippedFiles.length) throw new Error(`work-import dry run skipped ${dry.skippedFiles.length} file(s): ${dry.skippedFiles.slice(0, 5).join(", ")}; fix them first`);
    const before = epochOf(ctx);
    const r = importWork({ ...s, dataDir: ctx.hubData, ...domains });
    const after = regenerateEpoch(ctx, before);
    writeFileSync(marker(ctx), JSON.stringify({ at: new Date().toISOString(), epochBefore: before, epochAfter: after, eventsAppended: r.eventsToAppend, seedEvents: r.seedEvents, filesAdded: r.filesToAdd.length, filesUpdated: r.filesToUpdate.length }, null, 2) + "\n", { flag: "wx" });
  },
};
