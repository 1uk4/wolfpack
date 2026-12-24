/**
 * Golden bytes for the work write path, written BEFORE its disk I/O moves behind ports (work-wolfpack-Xh0dUUm).
 * work-writes.ts itself writes only the `.probe-*` file; the item .md and the ledger are written by @wolfpack/kb-store
 * on its behalf, through the exports called here. Every expected value below is a literal captured from the current code.
 * Ids and the per-transaction `w` token are random: the helper `norm` swaps ids for F/A/B and `w` for W1, W2, ... in order of
 * first appearance (interpolation approach; node:crypto is not mocked). The clock is faked (Date only), so `at` is fixed.
 */
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveWorkItem } from "@wolfpack/kb-store/client";
import { hubRoots } from "../../ports/layout.js";
import { applyOps, createItem, deleteItem, graduateItem, ledgerSize, readLedgerSince } from "./work-writes.js";
import { probeWorkStore, sweepProbeFiles } from "./work-store-probe.js";

const tmp: string[] = [];
let oldUmask = 0;
beforeEach(() => {
  oldUmask = process.umask(0);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-02T03:04:05.000Z"));
});
afterEach(() => {
  process.umask(oldUmask);
  vi.useRealTimers();
  while (tmp.length) {
    const p = tmp.pop()!;
    try {
      chmodSync(join(p, "kb", "base", "domains", "acme", "work"), 0o755);
    } catch {
      /* not there */
    }
    rmSync(p, { recursive: true, force: true });
  }
});

const mode = (p: string) => (statSync(p).mode & 0o777).toString(8);

function world() {
  const d = mkdtempSync(join(tmpdir(), "ww-disk-"));
  tmp.push(d);
  const roots = hubRoots(d);
  const dom = join(roots.kbBase, "domains", "acme");
  mkdirSync(dom, { recursive: true });
  const workDir = join(dom, "work");
  const ledger = join(d, "ledger", "work-events.jsonl");
  const F = createItem(roots, { kind: "feature", domain: "acme", title: "F", assignee: "ranger" } as never).id;
  const A = createItem(roots, { kind: "task", domain: "acme", title: "A", assignee: "ranger", partOf: F } as never).id;
  const B = createItem(roots, { kind: "task", domain: "acme", title: "B", assignee: "ranger", partOf: F } as never).id;
  const names: Record<string, string> = { [F]: "F", [A]: "A", [B]: "B" };
  const norm = (s: string): string => {
    const ws = new Map<string, string>();
    let out = s.replace(/"w":"([0-9a-f]{16})"/g, (_m, w: string) => `"w":"${ws.get(w) ?? (ws.set(w, `W${ws.size + 1}`), ws.get(w))}"`);
    for (const [id, n] of Object.entries(names)) out = out.split(id).join(`ID_${n}`);
    return out;
  };
  const md = (id: string) => norm(readFileSync(join(workDir, `${id}.md`), "utf8"));
  /** Ledger lines after the three creates, normalised. */
  const ledgerAfterCreates = () => norm(readFileSync(ledger, "utf8")).split("\n").slice(3).join("\n");
  const ledgerAll = () => norm(readFileSync(ledger, "utf8"));
  return { d, roots, dom, workDir, ledger, F, A, B, norm, md, ledgerAfterCreates, ledgerAll };
}

describe("work-writes disk bytes", () => {
  it("create writes the item .md and the ledger line byte for byte, with explicit modes", () => {
    const w = world();
    expect(readdirSync(w.workDir).sort()).toEqual([`${w.A}.md`, `${w.B}.md`, `${w.F}.md`].sort());
    expect(w.md(w.A)).toBe(
      '---\nid: ID_A\nnodeType: work\nkind: task\ndomain: acme\ntitle: "A"\nstage: plan\nassignee: ranger\npartOf: ID_F\ncreated: 2026-01-02\nupdated: 2026-01-02\nrevision: 1\n---\n\n# A\n\n## Plan\n\n## Notes\n\n',
    );
    expect(w.ledgerAll()).toBe(
      [
        '{"type":"work.created","id":"ID_F","at":"2026-01-02 03:04","w":"W1","kind":"feature","domain":"acme","title":"F","assignee":"ranger","area":null,"partOf":null,"successCriteria":null,"stage":"plan"}',
        '{"type":"work.created","id":"ID_A","at":"2026-01-02 03:04","w":"W2","kind":"task","domain":"acme","title":"A","assignee":"ranger","area":null,"partOf":"ID_F","successCriteria":null,"stage":"plan"}',
        '{"type":"work.created","id":"ID_B","at":"2026-01-02 03:04","w":"W3","kind":"task","domain":"acme","title":"B","assignee":"ranger","area":null,"partOf":"ID_F","successCriteria":null,"stage":"plan"}',
        "",
      ].join("\n"),
    );
    // umask 0: no explicit mode is passed anywhere, so the files get the 0666 default (0644 under a 022 umask).
    expect([mode(join(w.workDir, `${w.A}.md`)), mode(w.ledger)]).toEqual(["666", "666"]);
    expect([mode(w.workDir), mode(join(w.d, "ledger"))]).toEqual(["777", "777"]);
  });

  it("a title, criteria, stage and note batch rewrites the .md in place and appends one transaction to the ledger", () => {
    const w = world();
    applyOps(w.roots, w.A, [
      { op: "note", text: "hello" },
      { op: "title", title: "A2" },
      { op: "successCriteria", text: "works" },
      { op: "stage", to: "approved" },
    ] as never);
    expect(readdirSync(w.workDir)).toHaveLength(3);
    expect(w.md(w.A)).toBe(
      '---\nid: ID_A\nnodeType: work\nkind: task\ndomain: acme\ntitle: "A2"\nstage: approved\nassignee: ranger\nsuccessCriteria: "works"\npartOf: ID_F\ncreated: 2026-01-02\nupdated: 2026-01-02\nrevision: 2\n---\n\n# A2\n\n## Plan\n\n## Notes\n\n## Record\n\n- 03:04 [hub·note] hello\n\n',
    );
    expect(w.ledgerAfterCreates()).toBe(
      [
        '{"type":"work.content","id":"ID_A","at":"2026-01-02 03:04","w":"W4","what":"record"}',
        '{"type":"work.retitled","id":"ID_A","at":"2026-01-02 03:04","w":"W4","title":"A2"}',
        '{"type":"work.criteria","id":"ID_A","at":"2026-01-02 03:04","w":"W4","successCriteria":"works"}',
        '{"type":"work.staged","id":"ID_A","at":"2026-01-02 03:04","w":"W4","to":"approved"}',
        "",
      ].join("\n"),
    );
  });

  it("link, schedule and section write the dependent's .md and ledger; the schedule is in the ledger and rendered in the .md", () => {
    const w = world();
    applyOps(w.roots, w.A, [
      { op: "link", rel: "blocks", target: w.B },
      { op: "schedule", scheduledFor: "2026-02-01T10:00:00+00:00", durationMinutes: 30 },
    ] as never);
    applyOps(w.roots, w.A, [{ op: "section", name: "plan", text: "do it" }] as never);
    expect(w.md(w.B)).toBe(
      '---\nid: ID_B\nnodeType: work\nkind: task\ndomain: acme\ntitle: "B"\nstage: plan\nassignee: ranger\npartOf: ID_F\ndependsOn:\n  - ID_A\ncreated: 2026-01-02\nupdated: 2026-01-02\nrevision: 2\n---\n\n# B\n\n## Plan\n\n## Notes\n',
    );
    expect(w.md(w.A)).toBe(
      '---\nid: ID_A\nnodeType: work\nkind: task\ndomain: acme\ntitle: "A"\nstage: plan\nassignee: ranger\npartOf: ID_F\nscheduledFor: "2026-02-01T10:00:00+00:00"\ndurationMinutes: 30\ncreated: 2026-01-02\nupdated: 2026-01-02\nrevision: 3\n---\n\n# A\n\n## Plan\n\ndo it\n\n## Notes\n\n',
    );
    expect(w.ledgerAfterCreates()).toBe(
      [
        '{"type":"work.linked","id":"ID_B","at":"2026-01-02 03:04","w":"W4","rel":"depends_on","target":"ID_A"}',
        '{"type":"work.scheduled","id":"ID_A","at":"2026-01-02 03:04","w":"W4","scheduledFor":"2026-02-01T10:00:00+00:00","durationMinutes":30}',
        '{"type":"work.content","id":"ID_A","at":"2026-01-02 03:04","w":"W5","what":"section"}',
        "",
      ].join("\n"),
    );
  });

  it("archive and graduate rewrite in place (no move); delete unlinks only that item's .md and leaves the others untouched", () => {
    const w = world();
    applyOps(w.roots, w.A, [{ op: "archive" }] as never);
    graduateItem(w.roots, w.F);
    expect(readdirSync(w.workDir).sort()).toEqual([`${w.A}.md`, `${w.B}.md`, `${w.F}.md`].sort());
    expect(w.md(w.A)).toBe(
      '---\nid: ID_A\nnodeType: work\nkind: task\ndomain: acme\ntitle: "A"\nstage: plan\nassignee: ranger\npartOf: ID_F\narchived: true\ncreated: 2026-01-02\nupdated: 2026-01-02\nrevision: 2\n---\n\n# A\n\n## Plan\n\n## Notes\n',
    );
    expect(w.md(w.F)).toBe(
      '---\nid: ID_F\nnodeType: work\nkind: feature\ndomain: acme\ntitle: "F"\nstage: plan\nassignee: ranger\ngraduated: 2026-01-02\ncreated: 2026-01-02\nupdated: 2026-01-02\nrevision: 2\n---\n\n# F\n\n## Plan\n\n## Notes\n',
    );
    const bBefore = readFileSync(join(w.workDir, `${w.B}.md`), "utf8");
    expect(deleteItem(w.roots, w.A)).toEqual([w.A]);
    expect(readdirSync(w.workDir).sort()).toEqual([`${w.B}.md`, `${w.F}.md`].sort());
    expect(readFileSync(join(w.workDir, `${w.B}.md`), "utf8")).toBe(bBefore);
    expect(w.ledgerAfterCreates()).toBe(
      [
        '{"type":"work.archived","id":"ID_A","at":"2026-01-02 03:04","w":"W4"}',
        '{"type":"work.graduated","id":"ID_F","at":"2026-01-02 03:04","w":"W5"}',
        '{"type":"work.deleted","id":"ID_A","at":"2026-01-02 03:04","w":"W6"}',
        "",
      ].join("\n"),
    );
  });

  it("a hand-written .md keeps its title, body text, unknown frontmatter keys (in order) and its own created across a write (work-wolfpack-J9FbhqR)", () => {
    const w = world();
    const file = join(w.workDir, `${w.A}.md`);
    writeFileSync(
      file,
      `---\nid: ${w.A}\nnodeType: work\nkind: task\ndomain: acme\ntitle: "A"\nstage: plan\nassignee: ranger\nx-custom: keep me\ntags: [a, b]\ncreated: 2025-12-01\nupdated: 2025-12-01\nrevision: 1\n---\n\n# A\n\nfree text\n\n## Plan\n\nold plan\n`,
    );
    applyOps(w.roots, w.A, [{ op: "note", text: "n1" }] as never);
    expect(w.md(w.A)).toBe(
      '---\nid: ID_A\nnodeType: work\nkind: task\ndomain: acme\ntitle: "A"\nstage: plan\nassignee: ranger\npartOf: ID_F\nx-custom: keep me\ntags: [a, b]\ncreated: 2025-12-01\nupdated: 2026-01-02\nrevision: 2\n---\n\n# A\n\nfree text\n\n## Plan\n\nold plan\n\n## Record\n\n- 03:04 [hub·note] n1\n\n',
    );
  });

  it("keeps a legacy-format created as written and fills a missing updated from the write (work-wolfpack-J9FbhqR)", () => {
    const w = world();
    writeFileSync(
      join(w.workDir, `${w.A}.md`),
      `---\nid: ${w.A}\nnodeType: work\nkind: task\ndomain: acme\ntitle: "A"\nstage: plan\nassignee: ranger\nowner-note:\n  - first\n  - second\ncreated: Dec 1, 2025\n---\n\n# A\n\ntext\n`,
    );
    applyOps(w.roots, w.A, [{ op: "note", text: "n1" }] as never);
    const md = w.md(w.A);
    expect(md).toContain("owner-note:\n  - first\n  - second\ncreated: Dec 1, 2025\nupdated: 2026-01-02\n");
  });

  it("a corrupt .md is replaced by a fresh render from the ledger (its body is lost), and a missing .md is recreated", () => {
    const w = world();
    const file = join(w.workDir, `${w.A}.md`);
    writeFileSync(file, "not frontmatter at all\n");
    applyOps(w.roots, w.A, [{ op: "note", text: "n2" }] as never);
    expect(w.md(w.A)).toBe(
      '---\nid: ID_A\nnodeType: work\nkind: task\ndomain: acme\ntitle: "A"\nstage: plan\nassignee: ranger\npartOf: ID_F\ncreated: 2026-01-02\nupdated: 2026-01-02\nrevision: 2\n---\n\n# A\n\n## Record\n\n- 03:04 [hub·note] n2\n\n',
    );
    rmSync(file);
    applyOps(w.roots, w.A, [{ op: "note", text: "n3" }] as never);
    expect(existsSync(file)).toBe(true);
    expect(readdirSync(w.workDir)).toHaveLength(3);
  });
});

describe("work-writes ledger readers", () => {
  it("a missing ledger reads as empty with size 0", () => {
    const d = mkdtempSync(join(tmpdir(), "ww-disk-"));
    tmp.push(d);
    const roots = hubRoots(d);
    expect(ledgerSize(roots)).toBe(0);
    expect(readLedgerSince(roots, 0)).toEqual({ events: [], end: 0 });
  });

  it("skips a torn last line and non-JSON lines, reports end as the file size, and non-object JSON lines (array, scalar, null)", () => {
    const w = world();
    const size = ledgerSize(w.roots);
    appendFileSync(w.ledger, '{"type":"work.retitled","id":"x","at":"t","w":"z","title":"torn');
    expect(readLedgerSince(w.roots, size)).toEqual({ events: [], end: ledgerSize(w.roots) });
    expect(ledgerSize(w.roots) - size).toBe(63);
    appendFileSync(w.ledger, "\ngarbage\n[1]\n7\nnull\n");
    const r = readLedgerSince(w.roots, size);
    expect(r.end - size).toBe(83);
    expect(r.events).toEqual([]);
    expect(readLedgerSince(w.roots, r.end)).toEqual({ events: [], end: r.end });
  });
});

describe("work-writes probe file", () => {
  it("leaves no .probe-* file after a successful write", () => {
    const w = world();
    expect(readdirSync(w.workDir).filter((f) => f.startsWith(".probe-"))).toEqual([]);
    expect(readdirSync(w.dom)).toEqual(["work"]);
  });

  it.skipIf(process.getuid?.() === 0)("a refused probe throws, appends nothing to the ledger and leaves no file", () => {
    const w = world();
    const before = readFileSync(w.ledger, "utf8");
    chmodSync(w.workDir, 0o555);
    expect(() => createItem(w.roots, { kind: "task", domain: "acme", title: "C", assignee: "ranger" } as never)).toThrow(/EACCES/);
    expect(readFileSync(w.ledger, "utf8")).toBe(before);
    expect(readdirSync(w.workDir)).toHaveLength(3);
  });

  it("probing a domain whose work dir does not exist yet probes the nearest existing parent, leaves no file and creates no dir", () => {
    const w = world();
    mkdirSync(join(w.roots.kbBase, "domains", "fresh"));
    probeWorkStore(w.roots, "fresh");
    expect(readdirSync(join(w.roots.kbBase, "domains", "fresh"))).toEqual([]);
    probeWorkStore(w.roots, "brandnew");
    expect(readdirSync(join(w.roots.kbBase, "domains")).sort()).toEqual(["acme", "fresh"]);
  });

  it("the startup sweep removes only .probe-<hex> files, counts them, and skips a symlinked work dir", () => {
    const w = world();
    writeFileSync(join(w.workDir, ".probe-0123abcd"), "");
    writeFileSync(join(w.workDir, ".probe-DEADBEEF"), "");
    writeFileSync(join(w.workDir, ".probe-xyz"), "");
    writeFileSync(join(w.workDir, "keep.md"), "k");
    const other = join(w.roots.kbBase, "domains", "other");
    const elsewhere = join(w.d, "elsewhere");
    mkdirSync(other);
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, ".probe-ffff"), "");
    symlinkSync(elsewhere, join(other, "work"));
    expect(sweepProbeFiles(w.roots)).toBe(1);
    expect(
      readdirSync(w.workDir)
        .filter((f) => !f.endsWith(`.md`) || f === "keep.md")
        .sort(),
    ).toEqual([".probe-DEADBEEF", ".probe-xyz", "keep.md"]);
    expect(existsSync(join(elsewhere, ".probe-ffff"))).toBe(true);
    expect(resolveWorkItem(w.roots, "acme", w.A)).toBeTruthy();
  });
});
