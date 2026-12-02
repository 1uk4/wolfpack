import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readLedger, readSections, sectionsFile, writeSections } from "@wolfpack/kb/librarian";
import { createTokenStore } from "./auth.js";
import { parseArgs } from "./cli.js";
import { acquireKbWriterLock, kbLockFile } from "./kb-commits.js";
import { kbRetire, KbRetirePartialError } from "./kb-retire.js";
import { hubRoots } from "./layout.js";
import { createHubServer, type HubServer } from "./server.js";
import { seedTokens } from "./testing/tokens.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});
const put = (f: string, s: string) => {
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, s);
};
const sec = (id: string, domain: string, memberCount = 0) => ({
  id, domain, parent: null, depth: 0, label: id, title: id, centroid: [1, 0], memberCount, childIds: [], summary: "", summaryHash: "", dirty: false, memberCountAtLastLabel: 0, created: "2026-10-01T00:00:00.000Z", updated: "2026-10-01T00:00:00.000Z",
});
const entry = (id: string, section: string, extra = "") => `---\nid: ${id}\ntitle: T ${id}\ndomain: wolfpack\nsection: ${section}\n${extra}---\nbody ${id}\n`;
const A = "kb-wolfpack-AAAAAAA", B = "kb-wolfpack-BBBBBBB", C = "kb-wolfpack-CCCCCCC", P = "kb-wolfpack-PPPPPPP";

function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), "kb-retire-"));
  tmp.push(dataDir);
  const roots = hubRoots(dataDir);
  const ep = (id: string) => join(roots.kbBase, "domains", "wolfpack", "entries", `${id}.md`);
  const versions = (id: string) => {
    const d = join(roots.kbBase, "domains", "wolfpack", "versions", id);
    return existsSync(d) ? readdirSync(d) : [];
  };
  put(ep(A), entry(A, "sec-wolfpack-solo")); // the only entry of its section
  put(ep(B), entry(B, "sec-wolfpack-shared"));
  put(ep(C), entry(C, "sec-wolfpack-shared"));
  put(ep(P), entry(P, "sec-wolfpack-shared", "anchor: pinned-record\n"));
  put(join(roots.kbBase, "domains.yaml"), "domains:\n  wolfpack:\n    label: Wolfpack\n");
  writeSections(roots, [sec("sec-wolfpack-solo", "wolfpack", 1), sec("sec-wolfpack-shared", "wolfpack", 3)] as never);
  return { dataDir, roots, ep, versions };
}
const tokenCount = (dataDir: string) => createTokenStore(dataDir).list().length;

describe("hubd kb-retire", () => {
  it("dry run says what would be retired and which sections go, and writes nothing (even with a hub holding the lock)", async () => {
    const f = fixture();
    const lock = acquireKbWriterLock(f.dataDir);
    try {
      const r = await kbRetire({ dataDir: f.dataDir, ids: [A, B], dryRun: true });
      expect(r.retired.map((x) => x.entryId)).toEqual([A, B]);
      expect(r.sectionsRemoved).toEqual(["sec-wolfpack-solo"]); // shared still holds C and P
    } finally {
      lock.release();
    }
    expect(existsSync(f.ep(A))).toBe(true);
    expect(readSections(f.roots).length).toBe(2);
    expect(readLedger(f.roots).length).toBe(0);
  });

  it("retiring the last entry of a section removes the section, records both events and frees the lock", async () => {
    const f = fixture();
    await kbRetire({ dataDir: f.dataDir, ids: [A, B] });
    expect(existsSync(f.ep(A))).toBe(false);
    expect(existsSync(f.ep(C))).toBe(true);
    expect(readSections(f.roots).map((s) => s.id)).toEqual(["sec-wolfpack-shared"]);
    const ev = readLedger(f.roots).map((e) => `${e.t}:${"entryId" in e ? e.entryId : "sectionId" in e ? e.sectionId : ""}`);
    expect(ev).toContain(`entry_retired:${A}`);
    expect(ev).toContain(`entry_retired:${B}`);
    expect(ev).toContain("section_removed:sec-wolfpack-solo");
    expect(existsSync(kbLockFile(f.dataDir))).toBe(false);
  });

  it("an unknown id is an error and nothing is written", async () => {
    const f = fixture();
    await expect(kbRetire({ dataDir: f.dataDir, ids: [A, "kb-wolfpack-ZZZZZZZ"] })).rejects.toThrow(/kb-wolfpack-ZZZZZZZ/);
    expect(existsSync(f.ep(A))).toBe(true);
    expect(readLedger(f.roots).length).toBe(0);
  });

  it("an entry in an undeclared domain is a clear error, not an empty domain sent to the hub", async () => {
    const f = fixture();
    await expect(kbRetire({ dataDir: f.dataDir, ids: ["kb-nowhere-AAAAAAA"] })).rejects.toThrow(/domain.*nowhere/);
  });

  it("refuses an anchored entry in both modes unless --force", async () => {
    const f = fixture();
    await expect(kbRetire({ dataDir: f.dataDir, ids: [P] })).rejects.toThrow(/anchored.*--force/s); // hub stopped
    const lock = acquireKbWriterLock(f.dataDir);
    try {
      vi.stubGlobal("fetch", async () => {
        throw new Error("the hub must not be called for an anchored entry");
      });
      await expect(kbRetire({ dataDir: f.dataDir, ids: [P], port: 3999 })).rejects.toThrow(/anchored.*--force/s); // hub running
    } finally {
      lock.release();
    }
    expect(existsSync(f.ep(P))).toBe(true);
    expect(f.versions(P)).toEqual([]);
    await kbRetire({ dataDir: f.dataDir, ids: [P], force: true });
    expect(existsSync(f.ep(P))).toBe(false);
  });

  it("with the hub running, keeps a copy under versions/ before the delete and revokes the token on success and on a failed commit", async () => {
    const f = fixture();
    const before = tokenCount(f.dataDir);
    let status = 200;
    const calls: Array<{ url: string; body: any; copies: number }> = [];
    vi.stubGlobal("fetch", async (u: string, init: { body?: string }) => {
      calls.push({ url: new URL(String(u)).pathname, body: JSON.parse(init.body!), copies: f.versions(A).length });
      return new Response("{}", { status });
    });
    const lock = acquireKbWriterLock(f.dataDir);
    try {
      const r = await kbRetire({ dataDir: f.dataDir, ids: [A], port: 3999 });
      expect(r.mode).toBe("hub");
      // the stub hub deleted nothing, so the section is still in _sections.json: kept, not an error
      expect(r.sectionsRemoved).toEqual([]);
      expect(r.sectionsKept).toEqual(["sec-wolfpack-solo"]);
      expect(tokenCount(f.dataDir)).toBe(before);
      expect(calls.map((c) => c.url)).toEqual(["/v1/kb/commits"]); // no sections/remove call
      expect(calls[0]!.copies).toBe(1); // the copy existed when the delete went out
      expect(calls[0]!.body.changes.map((c: { op: string; path: string }) => `${c.op} ${c.path}`)).toEqual([`create retired/${A}.md`, "create RETIRED.md", `delete entries/${A}.md`]);
      expect(calls[0]!.body.changes[2]).toEqual({ op: "delete", domain: "wolfpack", path: `entries/${A}.md`, contentHash: null, prevHash: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) });
      expect(f.versions(A)[0]).toMatch(/-retired\.md$/);
      expect(readFileSync(join(f.roots.kbBase, "domains", "wolfpack", "versions", A, f.versions(A)[0]!), "utf-8")).toBe(entry(A, "sec-wolfpack-solo"));
      expect(existsSync(f.ep(A))).toBe(true); // copy, not move: the hub does the delete

      status = 500;
      await expect(kbRetire({ dataDir: f.dataDir, ids: [A], port: 3999 })).rejects.toThrow(/500/);
      expect(tokenCount(f.dataDir)).toBe(before);
    } finally {
      lock.release();
    }
  });

  it("against a real in-process hub: retires the entry, prunes the emptied section, keeps a copy and records the ledger", async () => {
    const f = fixture();
    seedTokens(f.dataDir);
    const hub = await createHubServer({ dataDir: f.dataDir, port: 0 });
    servers.push(hub);
    const r = await kbRetire({ dataDir: f.dataDir, ids: [A], port: Number(new URL(hub.url).port), host: "127.0.0.1" });
    expect(r.mode).toBe("hub");
    expect(r.sectionsRemoved).toEqual(["sec-wolfpack-solo"]);
    expect(r.sectionsKept).toEqual([]);
    expect(existsSync(f.ep(A))).toBe(false);
    expect(f.versions(A).length).toBe(1);
    expect(readFileSync(join(f.roots.kbBase, "domains", "wolfpack", "retired", `${A}.md`), "utf-8")).toMatch(/^status: retired$/m);
    expect(readFileSync(join(f.roots.kbBase, "domains", "wolfpack", "RETIRED.md"), "utf-8")).toContain(`[[${A}|`);
    expect(readSections(f.roots).map((s) => s.id)).toEqual(["sec-wolfpack-shared"]);
    const ev = readLedger(f.roots).map((e) => `${e.t}:${"entryId" in e ? e.entryId : "sectionId" in e ? e.sectionId : ""}`);
    expect(ev).toContain(`entry_retired:${A}`);
    expect(ev).toContain("section_removed:sec-wolfpack-solo");
  });

  it("an edit made after the copy and before the commit makes the hub refuse the delete, and nothing is lost", async () => {
    const f = fixture();
    seedTokens(f.dataDir);
    const hub = await createHubServer({ dataDir: f.dataDir, port: 0 });
    servers.push(hub);
    const realFetch = globalThis.fetch;
    const edited = entry(A, "sec-wolfpack-solo", "summary: curator edit\n");
    vi.stubGlobal("fetch", (u: string, init: RequestInit) => {
      writeFileSync(f.ep(A), edited); // a curator write between the copy and the commit
      return realFetch(u, init);
    });
    await expect(kbRetire({ dataDir: f.dataDir, ids: [A], port: Number(new URL(hub.url).port) })).rejects.toThrow(/409|conflict|stale/i);
    expect(readFileSync(f.ep(A), "utf-8")).toBe(edited); // the edit survives
    expect(f.versions(A).length).toBe(1); // the copy holds the text that was read, the pre-edit one
    expect(readFileSync(join(f.roots.kbBase, "domains", "wolfpack", "versions", A, f.versions(A)[0]!), "utf-8")).toBe(entry(A, "sec-wolfpack-solo"));
    expect(readSections(f.roots).map((s) => s.id)).toContain("sec-wolfpack-solo");
  });

  it("an unreadable _sections.json after the commit is a partial failure, not 'every section removed'", async () => {
    const f = fixture();
    vi.stubGlobal("fetch", async () => {
      writeFileSync(sectionsFile(f.roots), "{ not json");
      return new Response("{}", { status: 200 });
    });
    const lock = acquireKbWriterLock(f.dataDir);
    try {
      const err = await kbRetire({ dataDir: f.dataDir, ids: [A], port: 3999 }).catch((e) => e);
      expect(err).toBeInstanceOf(KbRetirePartialError);
      expect(err.report.retired.map((x: { entryId: string }) => x.entryId)).toEqual([A]);
      expect(err.report.sectionsRemoved).toEqual([]);
    } finally {
      lock.release();
    }
  });

  it("parses --id (repeatable), --dry-run and --force", () => {
    const a = parseArgs(["kb-retire", "--data-dir", "/d", "--id", A, "--id", B, "--dry-run", "--force"]);
    expect(a.retireIds).toEqual([A, B]);
    expect(a.dryRun).toBe(true);
    expect(a.force).toBe(true);
    expect(() => parseArgs(["kb-retire", "--data-dir", "/d"])).toThrow(/--id/);
  });
});
