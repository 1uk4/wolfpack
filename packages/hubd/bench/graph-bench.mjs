// Bench (not shipped): cold KB graph build at production scale; reports the max single event-loop block.
// usage: node [--cpu-prof] bench/graph-bench.mjs [entriesPerDomain=1170]
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { buildKbGraph, warmKbGraph } from "@wolfpack/kb-read/graph";

const per = Number(process.argv[2] ?? 1170);
const base = mkdtempSync(join(tmpdir(), "hubd-bench-"));
const doms = ["alpha", "beta", "gamma", "delta"];
for (const d of doms) {
  const dir = join(base, "domains", d);
  mkdirSync(join(dir, "entries"), { recursive: true });
  mkdirSync(join(dir, "work"), { recursive: true });
  const ids = [];
  for (let i = 0; i < per; i++) {
    const id = `kb-${d}-E${String(i).padStart(6, "0")}`;
    ids.push(id);
    const links = i > 0 ? `[[kb-${d}-E${String(i - 1).padStart(6, "0")}]]` : "";
    writeFileSync(
      join(dir, "entries", `${id}.md`),
      `---\nid: ${id}\ntitle: "Entry ${i}"\ndomain: ${d}\nkind: reference\nmaturity: active\nauthority: curated\ncurrency: live\nsummary: "About ${i}"\nupdated: 2026-11-01\nrelations:\n  - kind: see_also\n    target: ${ids[Math.max(0, i - 2)]}\n---\n\n${"Body text. ".repeat(120)} ${links}\n`,
    );
  }
  const sections = [];
  for (let s = 0; s < per / 10; s++)
    sections.push({ sectionId: `sec-${d}-${s}`, title: `Sec ${s}`, summary: "s", currency: "live", entryIds: ids.slice(s * 10, s * 10 + 10), children: [] });
  writeFileSync(join(dir, "_digest.json"), JSON.stringify({ domain: d, sections }));
  for (let w = 0; w < 300; w++)
    writeFileSync(join(dir, "work", `work-${d}-W${w}.md`), `---\nid: work-${d}-W${w}\nnodeType: work\nkind: task\ntitle: "w ${w}"\nstage: plan\n---\n\n# w\n`);
}
const h = monitorEventLoopDelay({ resolution: 5 });
h.enable();
let max = 0,
  last = performance.now();
const hb = setInterval(() => {
  const n = performance.now();
  max = Math.max(max, n - last - 5);
  last = n;
}, 5);
await new Promise((r) => setTimeout(r, 50));
last = performance.now();
if (process.env.WARM !== "0") await warmKbGraph({ kbBase: base }, { onlyDomains: doms }); // what the route does first (async, yields)
const t = performance.now();
const g = buildKbGraph({ kbBase: base }, { onlyDomains: doms });
const dur = performance.now() - t;
await new Promise((r) => setTimeout(r, 50));
const js = performance.now();
const body = JSON.stringify(g);
const jd = performance.now() - js;
clearInterval(hb);
h.disable();
console.log(
  JSON.stringify({
    scenario: "graph.cold",
    nodes: g.nodes.length,
    buildMs: Math.round(dur),
    stringifyMs: Math.round(jd),
    maxBlockMs: Math.round(max),
    bytes: body.length,
  }),
);
