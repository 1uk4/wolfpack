// wolfpack-test: no-cache
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const { scanSession } = await import(new URL("./scan.mjs", import.meta.url).href);
const { kbStock, ledgerFunnel, denFunnel } = await import(new URL("./kb-stock.mjs", import.meta.url).href);
const { buildReport, toMarkdown, parseArgs } = await import(new URL("./kb-analytics.mjs", import.meta.url).href);
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function makeDb(rows: Array<{ conv: number; model: unknown[]; kind?: string }>, owners: Record<number, number | null>) {
  const dir = mkdtempSync(join(tmpdir(), "kba-"));
  dirs.push(dir);
  const path = join(dir, "s.sqlite");
  const db = new DatabaseSync(path);
  db.exec(
    "create table conversations(id integer primary key, owner_conversation_id integer, record text); create table entries(id integer primary key, conversation_id integer, record text)",
  );
  for (const [id, o] of Object.entries(owners)) db.prepare("insert into conversations values (?,?,?)").run(Number(id), o, "{}");
  rows.forEach((r, i) =>
    db.prepare("insert into entries values (?,?,?)").run(i + 1, r.conv, JSON.stringify({ model: r.model, kind: r.kind ?? "x", id: i + 1 })),
  );
  db.close();
  return path;
}
const call = (id: string, name: string, args: unknown) => ({ role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] });
const res = (id: string, toolName: string, text: string, timestamp = 1_790_000_000_000) => ({
  role: "toolResult",
  toolCallId: id,
  toolName,
  content: [{ type: "text", text }],
  timestamp,
});

const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "kbb-"));
  dirs.push(d);
  return d;
};
const put = (p: string, text: string) => {
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, text);
};
const bashRes = (id: string, text = "ok") => res(id, "bash", text);

describe("kb analytics", () => {
  it("splits main and sub-agent calls, tracks search follow-up rank, zero results and re-search", () => {
    const body = "---\nid: kb-w-ReadMe1\n---\nbody";
    const path = makeDb(
      [
        { conv: 1, model: [call("a", "kb_search", { q: "x" })] },
        { conv: 1, model: [res("a", "kb_search", "kb-w-Other11 | A | s\nkb-w-ReadMe1 | B | s")] },
        { conv: 1, model: [call("b", "kb_read", { id: "kb-w-ReadMe1" })] },
        { conv: 1, model: [res("b", "kb_read", body)] },
        { conv: 1, model: [res("c", "kb_search", "")] },
        { conv: 2, model: [res("d", "kb_map", "tree")] },
      ],
      { 1: null, 2: 1 },
    );
    const s = scanSession({ label: "w", path });
    expect(s.tools.main).toEqual({ kb_search: 2, kb_read: 1 });
    expect(s.tools.sub).toEqual({ kb_map: 1 });
    expect(s.searches).toMatchObject({ total: 2, zero: 1, followedByRead: 1, rankHist: { 2: 1 }, researchWithin5: 1 });
    expect(s.readIds).toEqual({ "kb-w-ReadMe1": 1 });
    expect(s.readsFailed).toBe(0);
  });

  it("does not count a failed kb_read as a read or a search follow-up", () => {
    const path = makeDb(
      [
        { conv: 1, model: [res("a", "kb_search", "kb-w-Bad0001 | A | s")] },
        { conv: 1, model: [call("b", "kb_read", { id: "kb-w-Bad0001" })] },
        { conv: 1, model: [{ ...res("b", "kb_read", "id: kb-w-Bad0001"), isError: true }] },
        { conv: 1, model: [call("c", "kb_read", { id: "kb-w-Bad0002" })] },
        { conv: 1, model: [res("c", "kb_read", "entry not found")] },
      ],
      { 1: null },
    );
    const s = scanSession({ label: "w", path });
    expect(s.readsFailed).toBe(2);
    expect(s.readIds).toEqual({});
    expect(s.searches.followedByRead).toBe(0);
  });

  it("counts a compound grep && cat as a search plus a read, and stale-layout paths apart", () => {
    const path = makeDb(
      [
        { conv: 1, model: [call("a", "bash", { command: "grep -r x /m/kb-mirror/domains/w/entries && cat /m/kb-mirror/domains/w/entries/kb-w-AbCdEf1.md" })] },
        { conv: 1, model: [bashRes("a")] },
        { conv: 1, model: [call("b", "bash", { command: "ls /m/kb-mirror/wolfpack/" })] },
        { conv: 1, model: [bashRes("b")] },
        { conv: 1, model: [call("c", "read", { path: "/src/a.ts" })] },
        { conv: 1, model: [res("c", "read", "x")] },
      ],
      { 1: null },
    );
    const s = scanSession({ label: "w", path });
    expect(s.fileAccess).toEqual({ "main.search.domains": 1, "main.read.domains": 1, "main.search.stale": 1 });
    expect(s.readIds).toEqual({ "kb-w-AbCdEf1": 1 });
  });

  it("counts injected blocks and excludes sub-agent and injected text from corrections", () => {
    const sys = { role: "system", sections: { kb_access: "abcd", wolf_memory: "xy" }, timestamp: 1_790_000_000_000 };
    const path = makeDb(
      [
        { conv: 1, model: [sys] },
        { conv: 1, model: [{ role: "user", content: "<system-reminder>never</system-reminder>no, that is wrong" }], kind: "pi.user" },
        { conv: 1, model: [{ role: "user", content: "<system-reminder>wrong</system-reminder>fine" }], kind: "pi.user" },
        { conv: 2, model: [{ role: "user", content: "no, wrong" }], kind: "pi.user" },
      ],
      { 1: null, 2: 1 },
    );
    const s = scanSession({ label: "w", path });
    expect(s.injected).toEqual({ kb_access: { n: 1, chars: 4 }, wolf_memory: { n: 1, chars: 2 } });
    expect(s.corrections.ids).toEqual(["1:2"]);
    expect(s.corrections.rawIds).toBe(2);
  });

  it("builds the kb stock, ledger funnel and den funnel from fixtures", async () => {
    const root = tmp();
    const kb = join(root, "kb");
    put(join(kb, "w", "entries", "kb-w-AAAAAAA.md"), "---\nid: kb-w-AAAAAAA\ntitle: Alpha beta\nkind: note\ncreated: 2026-11-02\n---\nx");
    put(join(kb, "w", "entries", "kb-w-BBBBBBB.md"), "---\nid: kb-w-BBBBBBB\ntitle: Alpha beta\nkind: note\ncreated: 2026-11-03\n---\nx");
    const st = kbStock(kb, { "kb-w-AAAAAAA": 3 }, null);
    expect(st).toMatchObject({ total: 2, neverRead: 1, duplicateTitlePairs: 1, byDomain: { w: 2 } });
    expect(st.sections["w/(unplaced)"]).toMatchObject({ entries: 2, reads: 3, neverRead: 1 });

    const led = join(root, "led");
    put(
      join(led, "events.jsonl"),
      [
        JSON.stringify({ t: "decision", outcome: "create", at: "2026-11-02T00:00:00Z" }),
        "{broken",
        JSON.stringify({ t: "entry_retired", at: "2026-11-03T00:00:00Z" }),
      ].join("\n"),
    );
    const f = ledgerFunnel(led);
    expect(f.curator.total).toEqual({ create: 1 });
    expect(f.retirements.total).toBe(1);
    expect(f.badLines).toBe(1);

    const den = join(root, "den");
    put(join(den, "inbox", "a.md"), "---\ntitle: Log\nsummary: s\n---\nbody");
    const assess = () => ({ promotable: false, reason: 'reads as a session log: dated/log-style title "x"; 2 dated heading(s)' });
    expect(await denFunnel(den, assess)).toEqual({
      topics: { memory: 0, archive: 0, inbox: 1, held: 0 },
      held: { notPromotable: 1, byCode: { "dated-title": 1, "dated-heading": 1 } },
    });
  });

  it("keeps correction snippets out of the report JSON and markdown", async () => {
    const root = tmp();
    const path = makeDb([{ conv: 1, model: [{ role: "user", content: "no, SECRETSNIPPET is wrong" }], kind: "pi.user" }], { 1: null });
    put(join(root, "kb", "w", "entries", "kb-w-AAAAAAA.md"), "---\nid: kb-w-AAAAAAA\ntitle: T\n---\nx");
    mkdirSync(join(root, "led"));
    const report = await buildReport({ session: [`w=${path}`], ledger: join(root, "led"), kb: join(root, "kb"), out: join(root, "o") });
    // the CLI strips snippets before writing; the main outputs must be free of them
    for (const x of report.sessions) x.corrections.snippets = undefined;
    expect(JSON.stringify(report)).not.toContain("SECRETSNIPPET");
    expect(toMarkdown(report)).not.toContain("SECRETSNIPPET");
    expect(toMarkdown(report)).toContain("failed kb_read 0");
  });

  it("validates arguments and refuses --out inside --kb", () => {
    expect(parseArgs(["--session", "a=/x", "b=/y", "--kb", "/k", "--out", "/o"])).toMatchObject({ session: ["a=/x", "b=/y"], kb: "/k", out: "/o" });
    expect(() => parseArgs(["--session", "nopath"])).toThrow(/label=path/);
    expect(() => parseArgs(["--kb"])).toThrow(/needs a value/);
    expect(() => parseArgs(["--kb", "/k", "--out", "/k/out"])).toThrow(/inside --kb/);
  });
});
