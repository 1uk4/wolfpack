import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { kbBackfill as runBackfill } from "../../kb-backfill.js";
import type { CutoverContext, CutoverStep } from "../types.js";

const marker = (c: CutoverContext) => join(c.backupDir, "kb-backfill.json");
const wanted = (c: CutoverContext) => !!(c.options?.kbReceipts && c.options.kbInbox);

/** KB event backfill, only when the receipts and inbox dirs are given; otherwise "not needed". */
export const kbBackfill: CutoverStep = {
  name: "kb-backfill",
  check: (ctx) => (!wanted(ctx) ? { state: "done", detail: "not needed" } : existsSync(marker(ctx)) ? { state: "done", detail: "backfill marker present" } : { state: "pending" }),
  plan: () => ["run kb-backfill (receipts + inbox given)"],
  run: async (ctx) => {
    const o = ctx.options!;
    const r = await runBackfill({ receipts: o.kbReceipts!, inbox: o.kbInbox!, dataDir: ctx.hubData, ...(o.kbLibrarianLedger ? { librarianLedger: o.kbLibrarianLedger } : {}) });
    writeFileSync(marker(ctx), JSON.stringify({ at: new Date().toISOString(), eventsAppended: r.eventsAppended, skipped: r.skipped.length }, null, 2) + "\n", { flag: "wx" });
  },
};
