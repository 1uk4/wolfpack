import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadWorkState } from "@wolfpack/kb/client";
import { hubRoots } from "../layout.js";
import { readPack } from "../pack-file.js";
import { runCutover, snapshotHub } from "./index.js";

const walk = (dir: string, base = dir): string[] =>
  readdirSync(dir).sort().flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p, base) : [p.slice(base.length + 1)];
  });
const hashes = (dir: string) => Object.fromEntries(walk(dir).map((f) => [f, createHash("sha256").update(readFileSync(join(dir, f))).digest("hex")]));

const IDS = { acme: ["work-acme-AAAAAAA", "work-acme-BBBBBBB", "work-acme-CCCCCCC"], demo: ["work-demo-DDDDDDD", "work-demo-EEEEEEE"] };
const INBOX = "work-acme-IIIIIII";
const item = (id: string, domain: string) => ["---", `id: ${id}`, "nodeType: work", "kind: task", `domain: ${domain}`, `title: "t ${id}"`, "stage: plan", "assignee: ranger", "created: 2026-10-01", "updated: 2026-10-01", "---", "", `# t ${id}`, ""].join("\n");
const created = (id: string, domain: string) => JSON.stringify({ type: "work.created", id, at: "2026-10-01T00:00:00Z", kind: "task", domain, title: `t ${id}`, assignee: "ranger", stage: "plan" });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "cutover-e2e-"));
  const hubData = join(root, "hub");
  const backupDir = join(root, "backup");
  const oldConsole = join(root, "old-console");
  const outbox = join(root, "workerd");
  const w = (rel: string, body: string) => {
    const f = join(hubData, rel);
    mkdirSync(join(f, ".."), { recursive: true });
    writeFileSync(f, body);
  };
  for (const [d, ids] of Object.entries(IDS)) {
    for (const id of ids) w(`kb/base/domains/${d}/work/${id}.md`, item(id, d));
    w(`kb/base/domains/${d}/entries/note-${d}.md`, `---\nid: kb-${d}-note\ntitle: Note ${d}\n---\n\nbody\n`);
  }
  w(`kb/base/domains/acme/work/${INBOX}.md`, ["---", `id: ${INBOX}`, "nodeType: work", "kind: task", "domain: acme", 'title: "Inbox"', "container: true", "stage: plan", "---", ""].join("\n"));
  w("ledger/work-events.jsonl", [created(IDS.acme[0]!, "acme"), created(IDS.acme[0]!, "acme"), created(IDS.demo[0]!, "demo")].join("\n") + "\n");
  w("auth/tokens.json", JSON.stringify({ tokens: [{ id: "t1", hash: "aa", label: "alpha-phone", kind: "browser", owner: "casey", createdAt: "x" }, { id: "t2", hash: "bb", label: "alpha-laptop", kind: "browser", owner: "casey", createdAt: "x" }], pairings: [] }));
  w("auth/signing-key.json", JSON.stringify({ kid: "k", privateKeyPem: "p", publicKeyPem: "q" }));
  chmodSync(join(hubData, "auth/signing-key.json"), 0o600);
  w("prefs/owner/graph.render-settings.json", '{"a": 1}\n');
  w("registry/registry.json", JSON.stringify({ version: 1, hosts: [{ name: "box", address: "10.0.0.1" }], wolves: [{ name: "alpha", host: "box", domains: ["acme"], tools: [], status: "active" }, { name: "ranger", host: "box", domains: ["demo"], tools: [], status: "active" }], domains: [{ name: "acme", label: "Acme" }, { name: "demo", label: "Demo" }], subscriptions: [{ wolf: "alpha", domain: "acme" }, { wolf: "ranger", domain: "demo" }] }));
  mkdirSync(join(oldConsole, "data", "graph"), { recursive: true });
  writeFileSync(join(oldConsole, "data", "graph", "positions.json"), JSON.stringify({ n1: { x: 1, y: 2 } }));
  mkdirSync(join(outbox, "outbox"), { recursive: true });
  const models = join(root, "models.yaml");
  writeFileSync(models, "models:\n  main: { provider: acme, model: big }\n");
  const base = { hubData, backupDir, workerdData: [outbox], oldConsoleData: join(oldConsole, "data"), ledgerFreshMs: 0, noPortCheck: true, options: { modelsFrom: models }, log: () => {} };
  return { root, hubData, backupDir, outbox, base, w };
}

describe("hub cutover end to end", () => {
  it("plans without writing, applies every step once, skips on rerun, and resumes after a mid-run failure", async () => {
    const f = fixture();
    await snapshotHub({ hubData: f.hubData, backupDir: f.backupDir });
    const legacyBefore = hashes(join(f.hubData, "kb"));

    // 1. plan: all pending, nothing written
    const before = hashes(f.hubData);
    const planLog: string[] = [];
    await runCutover({ ...f.base, mode: "plan", log: (l) => planLog.push(l) });
    expect(hashes(f.hubData)).toEqual(before);
    for (const s of ["pack-import", "pack-identity", "work-import", "carryover", "checklist", "verify"]) expect(planLog.some((l) => l.startsWith(`${s}: would`))).toBe(true);
    expect(planLog).toContain("work-import: would domains [acme,demo] (all source domains); work files: acme 4, demo 2; file-only items to seed: 3; events to append: 0; skipped files: 0; Inbox containers: 1");
    expect(planLog.filter((l) => l.includes(": skipped (already") && !l.startsWith("kb-backfill"))).toEqual([]);

    // 5 (first half): corrupt tokens after work-import -> carryover refuses; pack steps need tokens, so corrupt approvals instead
    f.w("link/work-approvals.json", "{not json");
    const log1: string[] = [];
    await expect(runCutover({ ...f.base, mode: "apply", log: (l) => log1.push(l) })).rejects.toThrow(/not valid JSON/);
    expect(log1).toContain("work-import: done");
    const ledgerAfterFail = readFileSync(join(f.hubData, "ledger", "work-events.jsonl"), "utf8");
    const epochAfterFail = readFileSync(join(f.hubData, "work-epoch"), "utf8");

    // fix it, rerun: completes, work-import skipped, no duplicate events
    writeFileSync(join(f.hubData, "link", "work-approvals.json"), "{}");
    const log2: string[] = [];
    await runCutover({ ...f.base, mode: "apply", log: (l) => log2.push(l) });
    expect(log2.some((l) => l.startsWith("work-import: skipped"))).toBe(true);
    expect(log2).toContain("carryover: done");
    expect(readFileSync(join(f.hubData, "ledger", "work-events.jsonl"), "utf8")).toBe(ledgerAfterFail);
    expect(readFileSync(join(f.hubData, "work-epoch"), "utf8")).toBe(epochAfterFail);

    // 2. end state
    const pack = await readPack(f.hubData);
    expect(pack?.pack).toEqual({ id: "home", name: "Home pack", owner: "casey" });
    expect(pack?.models).toEqual({ main: { provider: "acme", model: "big" } });
    expect(Object.keys(pack?.machines ?? {})).toEqual(["box"]);
    expect(Object.keys(pack?.wolves ?? {}).sort()).toEqual(["alpha", "ranger"]);
    const state = loadWorkState(hubRoots(f.hubData));
    for (const id of [...IDS.acme, ...IDS.demo]) expect(state.has(id as never)).toBe(true);
    expect(state.has(INBOX as never)).toBe(false);
    expect(state.size).toBe(5);
    const events = readFileSync(join(f.hubData, "ledger", "work-events.jsonl"), "utf8").trim().split("\n");
    expect(events.filter((l) => l.includes(IDS.acme[0]!) && l.includes("work.created")).length).toBe(2); // the fixture's own duplicate stays in place; the import appended nothing
    expect(readFileSync(join(f.hubData, "work-epoch"), "utf8").trim()).toMatch(/^[0-9a-f]{8}$/);
    expect(readFileSync(join(f.hubData, "prefs/owner/console.render-settings.json"), "utf8")).toBe('{"a": 1}\n');
    expect(readFileSync(join(f.hubData, "prefs/owner/graph.render-settings.json"), "utf8")).toBe('{"a": 1}\n');
    expect(JSON.parse(readFileSync(join(f.hubData, "graph-positions.json"), "utf8"))).toEqual({ n1: { x: 1, y: 2 } });
    const list = readFileSync(join(f.backupDir, "cutover-checklist.md"), "utf8");
    expect(list).toContain("pack-identity");
    expect(list).toContain("alpha-phone");
    const legacyAfter = hashes(join(f.hubData, "kb"));
    for (const [k, v] of Object.entries(legacyBefore)) expect(legacyAfter[k]).toBe(v);

    // 3. second apply: everything skipped, nothing rewritten
    const settled = hashes(f.hubData);
    const log3: string[] = [];
    await runCutover({ ...f.base, mode: "apply", log: (l) => log3.push(l) });
    expect(log3.filter((l) => l.includes(": done"))).toEqual([]);
    expect(log3.filter((l) => l.includes(": skipped")).length).toBe(7);
    expect(hashes(f.hubData)).toEqual(settled);
  });

  it("a pending outbox entry makes apply refuse before any step runs", async () => {
    const f = fixture();
    await snapshotHub({ hubData: f.hubData, backupDir: f.backupDir });
    writeFileSync(join(f.outbox, "outbox", "m1.json"), "{}");
    const before = hashes(f.hubData);
    await expect(runCutover({ ...f.base, mode: "apply" })).rejects.toThrow(/outbox not drained/);
    expect(hashes(f.hubData)).toEqual(before);
    expect(existsSync(join(f.backupDir, "cutover-state.json"))).toBe(false);
  });
});
