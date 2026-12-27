// Bench: max event-loop block while reading kb entries (sync vs async) on ~4.7k synthetic entries.
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readKbEntry, readKbEntryAsync } from "@wolfpack/kb-read/graph";
const base = mkdtempSync(join(tmpdir(), "hubd-ebench-"));
for (let d = 0; d < 5; d++) {
  const dir = join(base, "domains", `d${d}`, "entries");
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 940; i++) writeFileSync(join(dir, `e${d}-${i}.md`), `---\nid: e${d}-${i}\ntitle: T${i}\n---\n${"lorem [[e0-1]] ipsum ".repeat(150)}\n`);
}
const roots = { kbBase: base };
let max = 0,
  last = performance.now();
const t = setInterval(() => {
  const n = performance.now();
  max = Math.max(max, n - last - 5);
  last = n;
}, 5);
const run = async (label, fn) => {
  max = 0;
  last = performance.now();
  for (let i = 0; i < 3; i++) await fn();
  await new Promise((r) => setTimeout(r, 20));
  console.log(JSON.stringify({ scenario: label, maxBlockMs: Math.round(max) }));
};
await run("entry sync x3 (first cold)", async () => readKbEntry(roots, "e0-1"));
await run("entry async x3 (warm cache)", () => readKbEntryAsync(roots, "e0-2"));
clearInterval(t);
