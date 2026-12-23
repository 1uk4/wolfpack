/**
 * Golden bytes and fs behaviour of the KB write path (kb-commits.ts), pinned BEFORE its disk I/O moves behind ports.
 * Approach: `node:crypto` randomBytes is mocked (a counter, so every suffix and ledger event id is a literal), the clock is
 * fixed with fake timers, `node:fs` is wrapped (pass-through) to record the write-side calls under the temp data dir, and
 * `process.umask(0)` makes the 0644 / 0666 / 0777 modes observable.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { contentHash, ledgerFile } from "@wolfpack/kb-store/shared";
import type { KbCommitRequest } from "@wolfpack/protocol";
import { hubRoots } from "../../ports/layout.js";
import { writeTestPack } from "../../testing/fixture.js";
import { KbRollbackError, applyKbCommit, kbJournalFile, recoverKbCommit, writeDurable } from "./kb-commits.js";

const h = vi.hoisted(() => ({
  counter: 0,
  log: [] as string[],
  root: "" as string,
  failRenameTo: "" as string,
  fds: new Map<number, string>(),
}));

vi.mock("node:crypto", async (orig) => {
  const a = await orig<typeof import("node:crypto")>();
  // Each call returns n bytes of an incrementing value (1, 2, 3...): hex suffixes and the ids built from them are literals.
  return { ...a, randomBytes: (n: number) => Buffer.alloc(n, ++h.counter) };
});

vi.mock("node:fs", async (orig) => {
  const a = await orig<typeof import("node:fs")>();
  const mine = (p: unknown) => h.root !== "" && typeof p === "string" && p.startsWith(h.root);
  const rel = (p: string) => p.slice(h.root.length).replaceAll(String(process.pid), "<pid>") || "/";
  return {
    ...a,
    openSync: (p: string, flags: string, mode?: number) => {
      const fd = (a.openSync as (...x: unknown[]) => number)(p, flags, mode);
      if (mine(p)) {
        h.fds.set(fd, rel(p));
        h.log.push(`open ${rel(p)} ${flags}${mode === undefined ? "" : " " + mode.toString(8)}`);
      }
      return fd;
    },
    fsyncSync: (fd: number) => {
      if (h.fds.has(fd)) h.log.push(`fsync ${h.fds.get(fd)}`);
      return a.fsyncSync(fd);
    },
    renameSync: (from: string, to: string) => {
      if (mine(from)) {
        h.log.push(`rename ${rel(from)} -> ${rel(to)}`);
        if (h.failRenameTo && to.endsWith(h.failRenameTo)) throw new Error("injected rename");
      }
      return a.renameSync(from, to);
    },
    rmSync: (p: string, o?: object) => {
      if (mine(p)) h.log.push(`rm ${rel(p)}`);
      return a.rmSync(p, o);
    },
    mkdirSync: (p: string, o?: object) => {
      if (mine(p)) h.log.push(`mkdir ${rel(p)}`);
      return a.mkdirSync(p, o);
    },
    truncateSync: (p: string, n?: number) => {
      if (mine(p)) h.log.push(`truncate ${rel(p)} ${n}`);
      return a.truncateSync(p, n);
    },
    appendFileSync: (p: string, d: string) => {
      if (mine(p)) h.log.push(`append ${rel(p)} ${JSON.stringify(d).length}b`);
      return a.appendFileSync(p, d);
    },
  };
});

const dirs: string[] = [];
let oldUmask = 0;
beforeEach(() => {
  oldUmask = process.umask(0);
  h.counter = 0;
  h.log = [];
  h.failRenameTo = "";
  h.fds.clear();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-02T03:04:05.678Z"));
});
afterEach(() => {
  vi.useRealTimers();
  process.umask(oldUmask);
  vi.restoreAllMocks();
  h.root = "";
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const A = "kb-alpha-aaaaaaa";
const B = "kb-alpha-bbbbbbb";
const entry = (id: string, body = "Body.\n") => `---\nid: ${id}\ntitle: "T"\ndomain: alpha\n---\n\n# T\n\n${body}`;
const ENTRY_A = entry(A);
const create = (id: string, content: string) => ({
  op: "create" as const,
  domain: "alpha",
  path: `entries/${id}.md`,
  content,
  contentHash: contentHash(content),
  prevHash: null,
});
const update = (id: string, prev: string, content: string) => ({
  op: "update" as const,
  domain: "alpha",
  path: `entries/${id}.md`,
  content,
  contentHash: contentHash(content),
  prevHash: contentHash(prev),
});
const del = (id: string, prev: string) => ({
  op: "delete" as const,
  domain: "alpha",
  path: `entries/${id}.md`,
  contentHash: null,
  prevHash: contentHash(prev),
});
const appendOp = (...lines: string[]) => ({ op: "append" as const, domain: "_den", path: "ledger/events.jsonl", lines });
const AUDIT = JSON.stringify({
  id: "ev-audit0001",
  at: "2026-10-02T03:04:05.678Z",
  t: "entry_managed",
  action: "retire",
  entryId: A,
  domain: "alpha",
  actor: "boss",
  reason: "why",
});
const req = (...changes: object[]) => ({ changes }) as unknown as KbCommitRequest;

function setup(files: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hubd-kbcommits-disk-"));
  dirs.push(dir);
  writeTestPack(dir, { alpha: { label: "Alpha" } });
  const dom = join(dir, "kb", "base", "domains", "alpha");
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(join(dom, p, ".."), { recursive: true });
    writeFileSync(join(dom, p), text);
  }
  mkdirSync(join(dom, "entries"), { recursive: true });
  const roots = hubRoots(dir);
  h.root = dir;
  h.log = [];
  const file = (p: string) => join(dom, p);
  const mode = (p: string) => (statSync(p).mode & 0o7777).toString(8);
  /** Every file under dataDir/kb and dataDir/run with bytes (text), skipping the pack fixture. */
  const tree = () => {
    const out: Record<string, string> = {};
    const walk = (d: string) => {
      for (const e of existsSync(d) ? readdirSync(d, { withFileTypes: true }) : []) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else out[p.slice(dir.length)] = readFileSync(p, "utf8");
      }
    };
    walk(join(dir, "kb"));
    walk(join(dir, "ledger"));
    walk(join(dir, "run"));
    return out;
  };
  const tmps = () => Object.keys(tree()).filter((p) => /\.tmp-/.test(p));
  return { dir, roots, file, mode, tree, tmps, ledger: () => (existsSync(ledgerFile(roots)) ? readFileSync(ledgerFile(roots), "utf8") : "") };
}

const LEGACY_B = `---\r\nid: ${B}\r\ntitle: "Old"\r\ndomain: alpha\r\n---\r\n\r\n# Old\r\n\r\nCRLF, no trailing newline.`;

describe("writeDurable / mkdirDurable", () => {
  it("writes tmp (open w 0644) -> fsync -> rename -> dir fsync, leaves no tmp, final mode 0644; strings and Buffers give the same bytes", () => {
    const t = setup();
    const f = join(t.dir, "kb", "base", "domains", "alpha", "entries", "x.md");
    writeDurable(f, "héllo\n");
    expect(h.log).toEqual([
      "open /kb/base/domains/alpha/entries/x.md.tmp-<pid>-01010101 w 644",
      "fsync /kb/base/domains/alpha/entries/x.md.tmp-<pid>-01010101",
      "rename /kb/base/domains/alpha/entries/x.md.tmp-<pid>-01010101 -> /kb/base/domains/alpha/entries/x.md",
      "open /kb/base/domains/alpha/entries r",
      "fsync /kb/base/domains/alpha/entries",
    ]);
    expect(readFileSync(f).toString("hex")).toBe("68c3a96c6c6f0a");
    expect(t.mode(f)).toBe("644");
    writeDurable(f, Buffer.from([0, 255, 10]));
    expect(readFileSync(f).toString("hex")).toBe("00ff0a");
    expect(t.tmps()).toEqual([]);
  });

  it("creates missing directories (0777 under umask 0) and fsyncs the parent of each one it created, deepest first", () => {
    const t = setup();
    const f = join(t.dir, "kb", "base", "domains", "alpha", "new", "deep", "y.md");
    writeDurable(f, "y");
    expect(h.log.slice(0, 6)).toEqual([
      "mkdir /kb/base/domains/alpha/new/deep",
      "open /kb/base/domains/alpha/new r",
      "fsync /kb/base/domains/alpha/new",
      "open /kb/base/domains/alpha r",
      "fsync /kb/base/domains/alpha",
      "open /kb/base/domains/alpha/new/deep/y.md.tmp-<pid>-01010101 w 644",
    ]);
    expect(t.mode(join(t.dir, "kb", "base", "domains", "alpha", "new", "deep"))).toBe("777");
  });

  it("a failed rename removes the tmp, leaves the old bytes and rethrows", () => {
    const t = setup({ "entries/x.md": "old" });
    h.failRenameTo = "entries/x.md";
    expect(() => writeDurable(t.file("entries/x.md"), "new")).toThrow("injected rename");
    expect(readFileSync(t.file("entries/x.md"), "utf8")).toBe("old");
    expect(t.tmps()).toEqual([]);
    expect(h.log).toContain("rm /kb/base/domains/alpha/entries/x.md.tmp-<pid>-01010101");
  });
});

describe("applyKbCommit golden bytes", () => {
  it("create + ledger append: entry bytes, ledger bytes, journal (mid-commit) bytes, modes and the exact fs sequence", () => {
    const t = setup();
    let journal = "";
    let journalMode = "";
    let ledgerMid = "";
    const out = applyKbCommit(t.roots, t.dir, req(create(A, ENTRY_A), appendOp(AUDIT)), {
      at: (s) => {
        if (s === "file:0") {
          journal = readFileSync(kbJournalFile(t.dir), "utf8");
          journalMode = t.mode(kbJournalFile(t.dir));
        }
        if (s === "ledger") ledgerMid = t.ledger();
      },
    });
    expect(out.committed).toBe(2);
    const EVENT =
      '{"id":"ev-2222222222","at":"2026-10-02T03:04:05.678Z","t":"entry_written","entryId":"kb-alpha-aaaaaaa","canonicalId":"kb-alpha-aaaaaaa","action":"create","runId":"run-010101010101"}';
    expect(ledgerMid).toBe("");
    expect(t.ledger()).toBe(EVENT + "\n" + AUDIT + "\n");
    expect(readFileSync(t.file(`entries/${A}.md`), "utf8")).toBe(ENTRY_A);
    expect(JSON.parse(journal)).toEqual({
      v: 1,
      ledgerOffset: 0,
      ledgerAppend: Buffer.from(EVENT + "\n" + AUDIT + "\n").toString("base64"),
      files: [{ rel: `kb/base/domains/alpha/entries/${A}.md`, prev: null }],
    });
    expect(journal).toBe(JSON.stringify(JSON.parse(journal))); // compact, key order v, ledgerOffset, ledgerAppend, files
    expect(journalMode).toBe("644");
    expect(t.mode(t.file(`entries/${A}.md`))).toBe("644");
    expect(t.mode(ledgerFile(t.roots))).toBe("666");
    expect(t.tmps()).toEqual([]);
    expect(Object.keys(t.tree()).sort()).toEqual([`/kb/base/domains/alpha/entries/${A}.md`, "/ledger/events.jsonl"]);
    expect(h.log).toEqual([
      "mkdir /run",
      "open / r",
      "fsync /",
      "open /run/kb-commit.journal.json.tmp-<pid>-03030303 w 644",
      "fsync /run/kb-commit.journal.json.tmp-<pid>-03030303",
      "rename /run/kb-commit.journal.json.tmp-<pid>-03030303 -> /run/kb-commit.journal.json",
      "open /run r",
      "fsync /run",
      "open /kb/base/domains/alpha/entries/kb-alpha-aaaaaaa.md.tmp-<pid>-04040404 w 644",
      "fsync /kb/base/domains/alpha/entries/kb-alpha-aaaaaaa.md.tmp-<pid>-04040404",
      "rename /kb/base/domains/alpha/entries/kb-alpha-aaaaaaa.md.tmp-<pid>-04040404 -> /kb/base/domains/alpha/entries/kb-alpha-aaaaaaa.md",
      "open /kb/base/domains/alpha/entries r",
      "fsync /kb/base/domains/alpha/entries",
      "mkdir /ledger", // appendLedger (events), then the append op's lines: two appends, one fsync
      "append /ledger/events.jsonl 213b",
      "mkdir /ledger",
      "append /ledger/events.jsonl 203b",
      "open /ledger/events.jsonl r",
      "fsync /ledger/events.jsonl",
      "rm /run/kb-commit.journal.json",
      "open /run r",
      "fsync /run",
    ]);
  });

  it("update of a legacy CRLF file, delete, and a ledger of retire events: exact new bytes, exact ledger", () => {
    const t = setup({ [`entries/${B}.md`]: LEGACY_B, [`entries/${A}.md`]: ENTRY_A });
    const NEWB = entry(B, "Changed.\n");
    applyKbCommit(t.roots, t.dir, req(update(B, LEGACY_B, NEWB), del(A, ENTRY_A)));
    expect(readFileSync(t.file(`entries/${B}.md`), "utf8")).toBe(NEWB);
    expect(existsSync(t.file(`entries/${A}.md`))).toBe(false);
    expect(t.ledger()).toBe(
      '{"id":"ev-2222222222","at":"2026-10-02T03:04:05.678Z","t":"entry_written","entryId":"kb-alpha-bbbbbbb","canonicalId":"kb-alpha-bbbbbbb","action":"merge","runId":"run-010101010101"}\n' +
        '{"id":"ev-3333333333","at":"2026-10-02T03:04:05.678Z","t":"entry_retired","entryId":"kb-alpha-aaaaaaa","reason":"kb commit","runId":"run-010101010101"}\n',
    );
    expect(t.mode(t.file(`entries/${B}.md`))).toBe("644");
    expect(t.tmps()).toEqual([]);
    expect(existsSync(kbJournalFile(t.dir))).toBe(false);
  });

  it("an entry with a section line and no _sections.json yet writes only the entry and the ledger (membership files belong to kb-curate)", () => {
    const t = setup();
    const content = entry(A).replace("domain: alpha\n", "domain: alpha\nsection: sec-alpha-one0001\n");
    applyKbCommit(t.roots, t.dir, req(create(A, content)));
    expect(Object.keys(t.tree()).sort()).toEqual([`/kb/base/domains/alpha/entries/${A}.md`, "/ledger/events.jsonl"]);
    expect(readFileSync(t.file(`entries/${A}.md`), "utf8")).toBe(content);
  });
});

describe("rollback and recovery", () => {
  const failAt = (stage: string) => (s: string) => {
    if (s === stage) throw new Error("injected");
  };

  it("a failure after the ledger append restores every pre-commit byte (legacy file, created file, ledger) and clears journal and tmps", () => {
    const t = setup({ [`entries/${B}.md`]: LEGACY_B });
    const priorLedger =
      '{"id":"ev-0000000000","at":"2026-01-01T00:00:00.000Z","t":"entry_written","entryId":"kb-alpha-zzzzzzz","canonicalId":"kb-alpha-zzzzzzz","action":"create"}\n';
    mkdirSync(join(t.dir, "ledger"), { recursive: true });
    writeFileSync(ledgerFile(t.roots), priorLedger);
    const before = t.tree();
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() =>
      applyKbCommit(t.roots, t.dir, req(update(B, LEGACY_B, entry(B, "N.\n")), create(A, ENTRY_A), appendOp(AUDIT)), { at: failAt("journal-drop") }),
    ).toThrow("rolled back");
    expect(readFileSync(t.file(`entries/${B}.md`), "utf8")).toBe(LEGACY_B);
    expect(existsSync(t.file(`entries/${A}.md`))).toBe(false);
    expect(t.ledger()).toBe(priorLedger);
    expect(t.tree()).toEqual(before);
    expect(h.log.filter((l) => l.startsWith("truncate"))).toEqual([`truncate /ledger/events.jsonl ${priorLedger.length}`]);
    expect(t.mode(t.file(`entries/${B}.md`))).toBe("644"); // restored through writeDurable
  });

  it("a failed tmp rename mid-commit rolls back and leaves no tmp", () => {
    const t = setup();
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.failRenameTo = `entries/${A}.md`;
    expect(() => applyKbCommit(t.roots, t.dir, req(create(A, ENTRY_A)))).toThrow();
    expect(t.tmps()).toEqual([]);
    expect(Object.keys(t.tree())).toEqual([]);
  });

  it("when rollback itself fails the journal stays at run/kb-commit.journal.json with the pre-commit bytes, and recovery restores them at startup", () => {
    const t = setup({ [`entries/${B}.md`]: LEGACY_B });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const NEWB = entry(B, "N.\n");
    let n = 0;
    expect(() =>
      applyKbCommit(t.roots, t.dir, req(update(B, LEGACY_B, NEWB), create(A, ENTRY_A), appendOp(AUDIT)), {
        at: (s) => {
          if (s === "journal-drop" || s === "rollback") throw new Error("injected" + n++);
        },
      }),
    ).toThrow(KbRollbackError);
    expect(err.mock.calls.map((c) => String(c[0]))).toContain("hubd: kb commit rollback FAILED; the journal is kept for recovery:");
    const jf = join(t.dir, "run", "kb-commit.journal.json");
    expect(kbJournalFile(t.dir)).toBe(jf);
    const j = JSON.parse(readFileSync(jf, "utf8"));
    expect(j.v).toBe(1);
    expect(j.ledgerOffset).toBe(0);
    expect(j.files).toEqual([
      { rel: `kb/base/domains/alpha/entries/${B}.md`, prev: Buffer.from(LEGACY_B).toString("base64") },
      { rel: `kb/base/domains/alpha/entries/${A}.md`, prev: null },
    ]);
    expect(Buffer.from(j.ledgerAppend, "base64").toString()).toContain(AUDIT + "\n");
    // the half-applied state is still on disk
    expect(readFileSync(t.file(`entries/${B}.md`), "utf8")).toBe(NEWB);
    expect(() => applyKbCommit(t.roots, t.dir, req(create("kb-alpha-ccccccc", entry("kb-alpha-ccccccc"))))).toThrow("awaiting recovery");

    expect(recoverKbCommit(t.roots, t.dir)).toBe(true);
    expect(readFileSync(t.file(`entries/${B}.md`), "utf8")).toBe(LEGACY_B);
    expect(existsSync(t.file(`entries/${A}.md`))).toBe(false);
    expect(t.ledger()).toBe("");
    expect(existsSync(jf)).toBe(false);
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([
      "hubd: recovered an interrupted KB commit: rolled back 2 file(s) and the KB ledger append (0 temp file(s) swept)",
    ]);
  });

  it("recovers a hand-written leftover journal: restores files, cuts the ledger back to the offset, sweeps *.tmp-* leftovers, keeps unrelated files", () => {
    const prior = "PRIOR LINE\n";
    const t = setup({ [`entries/${B}.md`]: "NEW BYTES", "entries/keep.tmp.md": "keep" });
    mkdirSync(join(t.dir, "run"), { recursive: true });
    writeFileSync(join(t.dir, "run", "kb-commit.journal.json.tmp-1-deadbeef"), "{torn");
    writeFileSync(t.file(`entries/${A}.md.tmp-99-0a0b0c0d`), "half");
    writeFileSync(t.file(`entries/${A}.md`), "created by the failed batch");
    mkdirSync(join(t.dir, "ledger"), { recursive: true });
    writeFileSync(ledgerFile(t.roots), prior + "APPENDED\n");
    writeFileSync(
      kbJournalFile(t.dir),
      JSON.stringify({
        v: 1,
        ledgerOffset: prior.length,
        ledgerAppend: Buffer.from("APPENDED\n").toString("base64"),
        files: [
          { rel: `kb/base/domains/alpha/entries/${B}.md`, prev: Buffer.from(LEGACY_B).toString("base64") },
          { rel: `kb/base/domains/alpha/entries/${A}.md`, prev: null },
        ],
      }),
    );
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(recoverKbCommit(t.roots, t.dir)).toBe(true);
    expect(readFileSync(t.file(`entries/${B}.md`), "utf8")).toBe(LEGACY_B);
    expect(t.mode(t.file(`entries/${B}.md`))).toBe("644");
    expect(existsSync(t.file(`entries/${A}.md`))).toBe(false);
    expect(t.ledger()).toBe(prior);
    expect(Object.keys(t.tree()).sort()).toEqual(
      [`/kb/base/domains/alpha/entries/${B}.md`, "/kb/base/domains/alpha/entries/keep.tmp.md", "/ledger/events.jsonl"].sort(),
    );
  });

  it("refuses to start on an unparseable journal and keeps it byte-identical", () => {
    const t = setup();
    mkdirSync(join(t.dir, "run"), { recursive: true });
    writeFileSync(kbJournalFile(t.dir), "{not json");
    expect(() => recoverKbCommit(t.roots, t.dir)).toThrow("unparseable");
    expect(readFileSync(kbJournalFile(t.dir), "utf8")).toBe("{not json");
  });

  it("legacy ledger without a trailing newline: the journal offset is the raw size and rollback cuts back to exactly it", () => {
    const t = setup();
    mkdirSync(join(t.dir, "ledger"), { recursive: true });
    writeFileSync(ledgerFile(t.roots), "LEGACY-NO-NEWLINE");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => applyKbCommit(t.roots, t.dir, req(create(A, ENTRY_A), appendOp(AUDIT)), { at: failAt("journal-drop") })).toThrow();
    expect(t.ledger()).toBe("LEGACY-NO-NEWLINE");
  });
});
