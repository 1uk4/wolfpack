import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readLedger, readSections, writeSections } from "@wolfpack/kb/librarian";
import { acquireKbWriterLock, kbLockFile } from "./kb-commits.js";
import { hubRoots } from "./layout.js";
import { kbRetire } from "./kb-retire.js";
import { parseArgs } from "./cli.js";

const tmp: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});
const put = (f: string, s: string) => {
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, s);
};
const sec = (id: string, domain: string, memberCount = 0) => ({
  id, domain, parent: null, depth: 0, label: id, title: id, centroid: [1, 0], memberCount, childIds: [], summary: "", summaryHash: "", dirty: false, memberCountAtLastLabel: 0, created: "2026-10-01T00:00:00.000Z", updated: "2026-10-01T00:00:00.000Z",
});
const entry = (id: string, section: string) => `---\nid: ${id}\ntitle: T ${id}\ndomain: wolfpack\nsection: ${section}\n---\nbody ${id}\n`;
const A = "kb-wolfpack-AAAAAAA", B = "kb-wolfpack-BBBBBBB", C = "kb-wolfpack-CCCCCCC";

function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), "kb-retire-"));
  tmp.push(dataDir);
  const roots = hubRoots(dataDir);
  const ep = (id: string) => join(roots.kbBase, "domains", "wolfpack", "entries", `${id}.md`);
  put(ep(A), entry(A, "sec-wolfpack-solo")); // the only entry of its section
  put(ep(B), entry(B, "sec-wolfpack-shared"));
  put(ep(C), entry(C, "sec-wolfpack-shared"));
  put(join(roots.kbBase, "domains.yaml"), "domains:\n  wolfpack:\n    label: Wolfpack\n");
  writeSections(roots, [sec("sec-wolfpack-solo", "wolfpack", 1), sec("sec-wolfpack-shared", "wolfpack", 2)] as never);
  return { dataDir, roots, ep };
}

describe("hubd kb-retire", () => {
  it("dry run says what would be retired and which sections go, and writes nothing (even with a hub holding the lock)", async () => {
    const f = fixture();
    const lock = acquireKbWriterLock(f.dataDir);
    try {
      const r = await kbRetire({ dataDir: f.dataDir, ids: [A, B], dryRun: true });
      expect(r.retired.map((x) => x.entryId)).toEqual([A, B]);
      expect(r.sectionsRemoved).toEqual(["sec-wolfpack-solo"]); // shared still holds C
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

  it("while a running hub holds the KB lock, goes through the hub's commit and section routes and touches nothing itself", async () => {
    const f = fixture();
    const calls: Array<{ url: string; body: any }> = [];
    vi.stubGlobal("fetch", async (u: string, init: { body?: string }) => {
      calls.push({ url: new URL(String(u)).pathname, body: init.body ? JSON.parse(init.body) : undefined });
      return new Response("{}", { status: 200 });
    });
    const lock = acquireKbWriterLock(f.dataDir);
    try {
      const r = await kbRetire({ dataDir: f.dataDir, ids: [A], port: 3999 });
      expect(r.mode).toBe("hub");
    } finally {
      lock.release();
    }
    expect(calls.map((c) => c.url)).toEqual(["/v1/kb/commits", "/v1/kb/sections/remove"]);
    expect(calls[0]!.body.changes).toEqual([{ op: "delete", domain: "wolfpack", path: `entries/${A}.md`, contentHash: null, prevHash: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) }]);
    expect(calls[1]!.body).toMatchObject({ domain: "wolfpack", sectionId: "sec-wolfpack-solo" });
    expect(readFileSync(f.ep(A), "utf-8")).toContain("body"); // the hub does the write, not this process
    expect(readLedger(f.roots).length).toBe(0);
  });

  it("parses --id (repeatable) and --dry-run", () => {
    const a = parseArgs(["kb-retire", "--data-dir", "/d", "--id", A, "--id", B, "--dry-run"]);
    expect(a.retireIds).toEqual([A, B]);
    expect(a.dryRun).toBe(true);
    expect(() => parseArgs(["kb-retire", "--data-dir", "/d"])).toThrow(/--id/);
  });
});
