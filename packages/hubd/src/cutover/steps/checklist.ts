import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CutoverContext, CutoverStep } from "../types.js";

const parts = (c: CutoverContext) => {
  const d = join(c.backupDir, "checklist.d");
  return existsSync(d) ? readdirSync(d).filter((n) => n.endsWith(".md")).sort() : [];
};
const assemble = (c: CutoverContext): string =>
  "# Cutover checklist\n\n" + parts(c).map((n) => `## ${n.slice(0, -3)}\n\n${readFileSync(join(c.backupDir, "checklist.d", n), "utf8").trim()}\n`).join("\n");
const outFile = (c: CutoverContext) => join(c.backupDir, "cutover-checklist.md");

/** Concatenate checklist.d/*.md (sorted, one heading per step) into cutover-checklist.md. */
export const checklist: CutoverStep = {
  name: "checklist",
  check: (c) => ({ state: existsSync(outFile(c)) && readFileSync(outFile(c), "utf8") === assemble(c) ? "done" : "pending" }),
  plan: (c) => [`write cutover-checklist.md from ${parts(c).length} step file(s)`],
  run: (c) => writeFileSync(outFile(c), assemble(c)),
};
