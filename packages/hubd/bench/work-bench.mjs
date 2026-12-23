// Bench (not shipped): work-state costs of a decide at production scale (1500 items, ~11k ledger lines).
import { mkdtempSync, appendFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { workLedgerFile } from "@wolfpack/kb-store/shared";
import { loadWorkState, appendWorkLedger } from "@wolfpack/kb-store/client";

const base = mkdtempSync(join(tmpdir(), "hubd-wbench-"));
const roots = { kbBase: base, opsRoot: join(base, "ops"), denLocal: join(base, "den") };
const file = workLedgerFile(roots);
mkdirSync(dirname(file), { recursive: true });
const lines = [];
const N = 1500;
for (let i = 0; i < N; i++) {
  const id = `work-alpha-W${String(i).padStart(6, "0")}`;
  lines.push({
    type: "work.created",
    id,
    at: "2026-11-01T00:00:00.000Z",
    kind: "task",
    domain: "alpha",
    title: `item ${i}`,
    assignee: "owner",
    stage: "plan",
    partOf: null,
    successCriteria: null,
    area: "x",
  });
  for (let k = 0; k < 6; k++) lines.push({ type: "work.staged", id, at: "2026-11-02T00:00:00.000Z", to: k % 2 ? "in_build" : "plan" });
}
appendFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
const time = (label, fn) => {
  const t = performance.now();
  fn();
  const d = Math.round(performance.now() - t);
  console.log(JSON.stringify({ scenario: label, maxBlockMs: d }));
};
time("work.coldLoad(parse+fold)", () => loadWorkState(roots));
time("work.warmLoad x5 (one decide's reads)", () => {
  for (let i = 0; i < 5; i++) loadWorkState(roots);
});
time("work.afterAppend load x5", () => {
  appendWorkLedger(roots, [{ type: "work.staged", id: "work-alpha-W000001", at: "2026-11-03T00:00:00.000Z", to: "plan" }]);
  for (let i = 0; i < 5; i++) loadWorkState(roots);
});
appendFileSync(file, JSON.stringify(lines[1]) + "\n"); // an external writer (git sync): signature changes, cache cold
time("work.afterExternalWrite load x5", () => {
  for (let i = 0; i < 5; i++) loadWorkState(roots);
});
