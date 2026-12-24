// wolfpack-test: no-cache
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const mod = (await import(new URL("./scan.mjs", import.meta.url).href)) as any;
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

describe("kb analytics scan", () => {
  it("parses search results with ranks", () => {
    expect(mod.parseSearchResults("kb-a-1234567 | T1 | s\nnoise\nkb-b-7654321 | T2 | s")).toEqual(["kb-a-1234567", "kb-b-7654321"]);
  });

  it("counts a grep over the mirror as one search and a cat as reads, stale layout apart", () => {
    expect(mod.classifyFileAccess("grep", { pattern: "x", path: "/m/domains/wolfpack/entries" })).toEqual({ kind: "search", layout: "domains", entries: [] });
    expect(mod.classifyFileAccess("bash", { command: "rg foo /m/kb-mirror/wolfpack/" })).toEqual({ kind: "search", layout: "stale", entries: [] });
    expect(mod.classifyFileAccess("read", { path: "/m/domains/wolfpack/entries/kb-wolfpack-AbCdEf1.md" })).toEqual({
      kind: "read",
      layout: "domains",
      entries: ["kb-wolfpack-AbCdEf1"],
    });
    expect(mod.classifyFileAccess("read", { path: "/src/a.ts" })).toBeNull();
  });

  it("matches the fixed correction patterns", () => {
    expect(mod.matchCorrections("No, that is wrong. I told you")).toEqual(["i-told-you", "wrong", "no-comma"]);
    expect(mod.matchCorrections("looks great")).toEqual([]);
  });

  it("keeps only owner-authored text and anchors never/don't", () => {
    const text = "<system-reminder>never do x</system-reminder>\nContext update: you never\nplease don't stop. I never knew";
    expect(mod.ownerText(text)).toBe("please don't stop. I never knew");
    expect(mod.matchCorrections(mod.ownerText(text))).toEqual(["dont"]);
  });

  it("splits main and sub-agent calls, tracks search follow-up rank, zero results and re-search", () => {
    const body = "---\nid: kb-w-ReadMe1\n---\nbody";
    const path = makeDb(
      [
        { conv: 1, model: [call("a", "kb_search", { q: "x" })] },
        { conv: 1, model: [res("a", "kb_search", "kb-w-Other11 | A | s\nkb-w-ReadMe1 | B | s")] },
        { conv: 1, model: [call("b", "kb_read", { id: "kb-w-ReadMe1" })] },
        { conv: 1, model: [res("b", "kb_read", body)] },
        { conv: 1, model: [res("c", "kb_search", "")] },
        { conv: 1, model: [{ role: "user", content: "no, that is wrong" }], kind: "pi.user" },
        { conv: 2, model: [res("d", "kb_map", "tree")] },
      ],
      { 1: null, 2: 1 },
    );
    const s = mod.scanSession({ label: "w", path });
    expect(s.tools.main).toEqual({ kb_search: 2, kb_read: 1 });
    expect(s.tools.sub).toEqual({ kb_map: 1 });
    expect(s.searches).toMatchObject({ total: 2, zero: 1, followedByRead: 1, rankHist: { 2: 1 }, researchWithin5: 1 });
    expect(s.readIds).toEqual({ "kb-w-ReadMe1": 1 });
    expect(s.corrections.ids).toEqual(["1:6"]);
  });
});
