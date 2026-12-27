// Bench (not shipped): max event-loop block while the owner approves a graduation at production scale (1500 items, 4.7k entries, feature + N children).
// Run: cd packages/hubd && node bench/run-ts.mjs bench/decide-bench.ts [children=15]
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { workLedgerFile } from "@wolfpack/kb-store/shared";
import { createHubServer } from "../src/server.js";
import { hubRoots } from "../src/ports/layout.js";
import { OP, OP_TOKEN, seedTokens, workerTokenFor } from "../src/testing/tokens.js";
import { packSeeder } from "../src/testing/pack-seed.js";

const N = Number(process.argv[2] ?? 15);
async function main(): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), "hubd-dstall-"));
  seedTokens(dataDir, ["hA"]);
  const roots = hubRoots(dataDir);
  const lines: string[] = [];
  for (let i = 0; i < 1500; i++) {
    const id = `work-personal-Z${String(i).padStart(6, "0")}`;
    lines.push(
      JSON.stringify({
        type: "work.created",
        id,
        at: "2026-10-01 10:00",
        kind: "task",
        domain: "personal",
        title: `Item ${i}`,
        assignee: "wa",
        area: null,
        partOf: null,
        successCriteria: "c",
        stage: "plan",
        container: false,
      }),
    );
    for (let k = 0; k < 6; k++) lines.push(JSON.stringify({ type: "work.noted", id, at: "2026-10-02 10:00", text: "lorem ipsum ".repeat(30) }));
  }
  mkdirSync(dirname(workLedgerFile(roots)), { recursive: true });
  appendFileSync(workLedgerFile(roots), lines.join("\n") + "\n");
  const ed = join(roots.kbBase, "domains", "personal", "entries");
  mkdirSync(ed, { recursive: true });
  for (let i = 0; i < 4700; i++) writeFileSync(join(ed, `e${i}.md`), `---\nid: e${i}\ntitle: T${i}\n---\n${"lorem [[e1]] ipsum ".repeat(150)}\n`);
  const hub = await createHubServer({ dataDir, graphEventCoalesceMs: 0 });
  try {
    const seed = packSeeder(hub.url, OP);
    await seed.workspace("personal");
    await seed.machine("hA");
    await seed.wolf("wa", { host: "hA", domains: ["personal"] });
    const api = (key: string, method: string, path: string, body?: unknown) =>
      fetch(`${hub.url}${path}`, {
        method,
        headers: { Authorization: `Bearer ${key}`, "X-Wolf": "wa", ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    const W = workerTokenFor("hA");
    const mk = async (b: object) =>
      ((await (await api(OP_TOKEN, "POST", "/v1/work", { domain: "personal", assignee: "wa", body: "x", ...b })).json()) as { item: { id: string } }).item.id;
    const fid = await mk({ kind: "feature", title: "F" });
    for (let i = 0; i < N; i++) await mk({ kind: "task", title: `child ${i}`, partOf: fid, successCriteria: "ok" });
    const contributions = Array.from({ length: N }, (_, i) => ({
      id: `t${i}`,
      title: "T",
      summary: "s",
      body: "Body ".repeat(400),
      initiative: false,
      history: [],
    }));
    const q = (
      (await (await api(W, "POST", `/v1/work/${fid}/requests`, { wolf: "wa", kind: "graduate", preview: { contributions } })).json()) as {
        request: { id: string };
      }
    ).request;
    await api(OP_TOKEN, "GET", "/v1/work");
    await new Promise((res) => setTimeout(res, 4000)); // warm; let the startup scan settle
    let max = 0,
      last = performance.now();
    const t = setInterval(() => {
      const n = performance.now();
      max = Math.max(max, n - last - 5);
      last = n;
    }, 5);
    const r = await api(OP_TOKEN, "POST", `/v1/work/requests/${q.id}/approve`);
    await new Promise((res) => setTimeout(res, 300));
    clearInterval(t);
    console.log(JSON.stringify({ scenario: `graduate approve, ${N} children`, status: r.status, maxBlockMs: Math.round(max) }));
  } finally {
    await hub.close();
  }
}
await main();
