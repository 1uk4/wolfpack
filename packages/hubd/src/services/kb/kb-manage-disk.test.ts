/** createKbManage reads the KB tree directly and hands ONE batch to the commit queue: the batch (bytes, names, ledger line) with a fixed clock, plus legacy hand-written files. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { KbCommitRequest } from "@wolfpack/protocol";
import { ledgerFile } from "@wolfpack/kb-store/shared";
import { hubRoots } from "../../ports/layout.js";
import { writeTestPack } from "../../testing/fixture.js";
import { createKbManage } from "./kb-manage.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const A = "kb-alpha-aaaaaaa";
const actor = { kind: "operator", id: "boss" } as never;
const NOW = new Date("2026-10-02T03:04:05.678Z");

function setup(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "hubd-kbmanage-disk-"));
  dirs.push(dir);
  writeTestPack(dir, { alpha: { label: "Alpha" } });
  const dom = join(dir, "kb", "base", "domains", "alpha");
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(join(dom, p, ".."), { recursive: true });
    writeFileSync(join(dom, p), text);
  }
  const sent: KbCommitRequest[] = [];
  const m = createKbManage({
    dataDir: dir,
    roots: hubRoots(dir),
    now: () => NOW,
    commit: async (_a, req) => {
      sent.push(req);
      return {} as never;
    },
  });
  return { dir, m, sent };
}

// A legacy hand-written entry: CRLF-free but no trailing newline, extra key order.
const legacy = `---\nid: ${A}\ntitle: "Old"\ndomain: alpha\n---\n\n# Old\n\nNo trailing newline.`;

describe("kb-manage batches", () => {
  it("retire hands one batch: snapshot of the exact legacy bytes under versions/, the retired file, RETIRED.md, the live drop and one audit line", async () => {
    const t = setup({ [`entries/${A}.md`]: legacy });
    const r = await t.m.retire(actor, { ids: [A], reason: "why", confirm: false } as never);
    expect(r.status).toBe("preview");
    expect(t.sent).toEqual([]);
    const hash = r.entries[0]!.hash;
    await t.m.retire(actor, { ids: [A], reason: "why", confirm: true, expect: { [A]: hash } } as never);
    expect(t.sent).toHaveLength(1);
    const changes = t.sent[0]!.changes;
    const audit = changes.pop() as { op: string; domain: string; path: string; lines: string[] };
    const H = "sha256:081bf209461011433573157a3e24818e198dc663e4542df7c27e9eb06e1b3736";
    expect(changes).toEqual([
      { op: "create", domain: "alpha", path: `versions/${A}/2026-10-02T03-04-05.678Z-retired.md`, content: legacy, contentHash: H, prevHash: null },
      {
        op: "create",
        domain: "alpha",
        path: `retired/${A}.md`,
        prevHash: null,
        contentHash: "sha256:f36295278c3fdb48b5ca757615b53e18e74aeb81cb361d4a9073d8ba2cf6803f",
        content: `---\nid: ${A}\ntitle: "Old"\ndomain: alpha\nstatus: retired\nretiredAt: 2026-10-02T03:04:05.678Z\nretiredReason: "why"\n---\n\n# Old\n\nNo trailing newline.`,
      },
      {
        op: "create",
        domain: "alpha",
        path: "RETIRED.md",
        prevHash: null,
        contentHash: "sha256:aed0636bfecd33596483aa24bda7b2e5fcd9caab6c5ce02de54ccaa53a21aa00",
        content: `# alpha \u2014 retired entries\n\n1 retired entry.\n\n- [[${A}|Old]] \u2014 # Old No trailing newline.\n`,
      },
      { op: "delete", domain: "alpha", path: `entries/${A}.md`, contentHash: null, prevHash: H },
    ]);
    expect([audit.op, audit.domain, audit.path, audit.lines.length]).toEqual(["append", "_den", "ledger/events.jsonl", 1]);
    const { id: _id, at: _at, ...line } = JSON.parse(audit.lines[0]!);
    expect(line).toEqual({
      t: "entry_managed",
      action: "retire",
      entryId: A,
      domain: "alpha",
      actor: "operator:boss",
      reason: "why",
      revision: `versions/${A}/2026-10-02T03-04-05.678Z-retired.md`,
    });
  });

  it("a second retire in the same millisecond picks the next free versions/ name", async () => {
    const t = setup({ [`entries/${A}.md`]: legacy, [`versions/${A}/2026-10-02T03-04-05.678Z-retired.md`]: "old snapshot\n" });
    const r = await t.m.retire(actor, { ids: [A], reason: "again" } as never);
    expect(r.entries[0]!.restoreFrom).toBe(`versions/${A}/2026-10-02T03-04-05.679Z-retired.md`);
  });

  it("history tolerates a hand-written ledger with a torn last line and blank lines", async () => {
    const t = setup({ [`entries/${A}.md`]: legacy });
    const file = ledgerFile(hubRoots(t.dir));
    mkdirSync(join(file, ".."), { recursive: true });
    const line = `{"t":"entry_managed","id":"ev-1","at":"2026-10-01T00:00:00.000Z","action":"retire","entryId":"${A}","domain":"alpha","actor":"operator:boss","reason":"old","revision":"versions/${A}/x-retired.md"}`;
    writeFileSync(file, `${line}\n\n{"t":"entry_man`);
    const h = t.m.history(A);
    expect(h.events).toEqual([
      {
        at: "2026-10-01T00:00:00.000Z",
        t: "entry_managed",
        entryId: A,
        actor: "operator:boss",
        reason: "old",
        action: "retire",
        revision: `versions/${A}/x-retired.md`,
      },
    ]);
    expect(h.state).toBe("live");
  });

  it("a missing entry is not_found and writes nothing", async () => {
    const t = setup({});
    await expect(t.m.retire(actor, { ids: [A], reason: "x" } as never)).rejects.toThrow(/no live entry/);
    expect(t.sent).toEqual([]);
  });
});
