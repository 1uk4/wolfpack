/** kb-revisions disk bytes: state.json, manifest.json and changes.jsonl as written today, legacy loads, torn-tail repair. Random ids are mocked (node:crypto randomBytes -> 0xab bytes). */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:crypto", async (orig) => {
  const real = await orig<typeof import("node:crypto")>();
  const randomBytes = (n: number) => Buffer.alloc(n, 0xab);
  return { ...real, randomBytes, default: { ...real, randomBytes } };
});

import { createKbRevisions } from "./kb-revisions.js";

const tmp: string[] = [];
beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

const HA = "sha256:b6a98d9ce9a2d9149288fa3df42d377c3e42737afdcdaf714e33c0a100b51060"; // contentHash("alpha\n")
const row = (o: object) => JSON.stringify(o) + "\n";

function setup(files: Record<string, string> = {}, now = () => 1_000_000) {
  const dir = mkdtempSync(join(tmpdir(), "kbrev-disk-"));
  tmp.push(dir);
  const kbBase = join(dir, "kb", "base");
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(join(kbBase, "domains", "alpha", p, ".."), { recursive: true });
    writeFileSync(join(kbBase, "domains", "alpha", p), c);
  }
  mkdirSync(join(kbBase, "domains", "alpha"), { recursive: true });
  const rev = join(dir, "kb-rev", "alpha");
  const mk = (extra = {}) => createKbRevisions({ dataDir: dir, roots: { kbBase, denLocal: dir } as never, now, pollMs: 0, ...extra });
  const read = (f: string) => readFileSync(join(rev, f), "utf8");
  return { dir, kbBase, rev, mk, read };
}

describe("kb revisions file bytes", () => {
  it("writes the exact state, manifest and change log on a first scan, 0644, no tmp file left", () => {
    const oldMask = process.umask(0);
    try {
      const t = setup({ "entries/a.md": "alpha\n" });
      t.mk().init();
      expect(t.read("state.json")).toBe('{"v":1,"epoch":"abababababababab","rev":1,"floor":0}');
      expect(t.read("manifest.json")).toBe(`{"v":1,"rev":1,"files":{"entries/a.md":"${HA}"}}`);
      expect(t.read("changes.jsonl")).toBe(row({ rev: 1, ts: 1_000_000, path: "entries/a.md", op: "create", contentHash: HA, c: 1 }));
      expect(readdirSync(t.rev).sort()).toEqual(["changes.jsonl", "manifest.json", "state.json"]);
      for (const f of ["changes.jsonl", "manifest.json", "state.json"]) expect(statSync(join(t.rev, f)).mode & 0o777).toBe(0o644);
    } finally {
      process.umask(oldMask);
    }
  });

  it("appends one JSON row per change, newline-terminated, as a batch sharing c", () => {
    const t = setup({ "entries/a.md": "alpha\n" });
    let clock = 1_000_000;
    const r = t.mk({ now: () => clock });
    r.init();
    clock = 2_000_000;
    writeFileSync(join(t.kbBase, "domains", "alpha", "entries", "a.md"), "beta\n");
    writeFileSync(join(t.kbBase, "domains", "alpha", "entries", "b.md"), "bee\n");
    r.scan({ settle: false });
    const lines = t.read("changes.jsonl").split("\n");
    expect(lines.length).toBe(4);
    expect(lines[3]).toBe("");
    expect(JSON.parse(lines[1])).toMatchObject({ rev: 2, ts: 2_000_000, path: "entries/a.md", op: "update", c: 2 });
    expect(JSON.parse(lines[2])).toMatchObject({ rev: 3, path: "entries/b.md", op: "create", c: 2 });
    expect(lines[1]).toMatch(/^\{"rev":2,"ts":2000000,"path":"entries\/a\.md","op":"update","contentHash":"sha256:[0-9a-f]{64}","c":2\}$/);
    rmSync(join(t.kbBase, "domains", "alpha", "entries", "a.md"));
    r.scan({ settle: false });
    const last = t.read("changes.jsonl").trimEnd().split("\n").pop()!;
    expect(last).toBe('{"rev":4,"ts":2000000,"path":"entries/a.md","op":"delete","contentHash":null,"c":4}');
    expect(t.read("state.json")).toBe('{"v":1,"epoch":"abababababababab","rev":4,"floor":0}');
    expect(readdirSync(t.rev).sort()).toEqual(["changes.jsonl", "manifest.json", "state.json"]);
  });

  it("loads hand-written legacy files (rows without c) and leaves them byte-identical", () => {
    const t = setup({ "entries/a.md": "alpha\n" });
    mkdirSync(t.rev, { recursive: true });
    const state = '{"v":1,"epoch":"legacyepoch","rev":1,"floor":0}';
    const man = `{"v":1,"rev":1,"files":{"entries/a.md":"${HA}"}}`;
    const log = row({ rev: 1, ts: 5, path: "entries/a.md", op: "create", contentHash: HA });
    writeFileSync(join(t.rev, "state.json"), state);
    writeFileSync(join(t.rev, "manifest.json"), man);
    writeFileSync(join(t.rev, "changes.jsonl"), log);
    const r = t.mk();
    r.init();
    expect(r.head("alpha")).toEqual({ epoch: "legacyepoch", revision: 1, floor: 0 });
    expect(r.commits("alpha").map((c) => c.c)).toEqual([1]);
    expect([t.read("state.json"), t.read("manifest.json"), t.read("changes.jsonl")]).toEqual([state, man, log]);
  });

  it("drops a torn last row: the log is rewritten to the whole rows only", () => {
    const t = setup({ "entries/a.md": "alpha\n" });
    mkdirSync(t.rev, { recursive: true });
    const good = row({ rev: 1, ts: 5, path: "entries/a.md", op: "create", contentHash: HA, c: 1 });
    writeFileSync(join(t.rev, "state.json"), '{"v":1,"epoch":"legacyepoch","rev":1,"floor":0}');
    writeFileSync(join(t.rev, "manifest.json"), `{"v":1,"rev":1,"files":{"entries/a.md":"${HA}"}}`);
    writeFileSync(join(t.rev, "changes.jsonl"), good + '{"rev":2,"ts":6,"pa');
    const r = t.mk();
    r.init();
    expect(t.read("changes.jsonl")).toBe(good);
    expect(r.head("alpha")).toEqual({ epoch: "legacyepoch", revision: 1, floor: 0 });
    expect(readdirSync(t.rev).sort()).toEqual(["changes.jsonl", "manifest.json", "state.json"]);
  });

  it("raises the floor to state.rev when the log file is missing, and rewrites an empty log", () => {
    const t = setup({ "entries/a.md": "alpha\n" });
    mkdirSync(t.rev, { recursive: true });
    writeFileSync(join(t.rev, "state.json"), '{"v":1,"epoch":"legacyepoch","rev":3,"floor":0}');
    writeFileSync(join(t.rev, "manifest.json"), `{"v":1,"rev":3,"files":{"entries/a.md":"${HA}"}}`);
    const r = t.mk();
    r.init();
    expect(t.read("changes.jsonl")).toBe("");
    expect(t.read("state.json")).toBe('{"v":1,"epoch":"legacyepoch","rev":3,"floor":3}');
    expect(t.read("manifest.json")).toBe(`{"v":1,"rev":3,"files":{"entries/a.md":"${HA}"}}`);
  });

  it("rebuilds from disk with a synthetic revision and a fresh epoch when state.json is corrupt and the manifest is missing", () => {
    const t = setup({ "entries/a.md": "alpha\n" });
    mkdirSync(t.rev, { recursive: true });
    writeFileSync(join(t.rev, "state.json"), "{not json");
    writeFileSync(join(t.rev, "changes.jsonl"), row({ rev: 1, ts: 5, path: "entries/a.md", op: "create", contentHash: HA, c: 1 }));
    t.mk().init();
    expect(t.read("state.json")).toBe('{"v":1,"epoch":"abababababababab","rev":2,"floor":2}');
    expect(t.read("manifest.json")).toBe(`{"v":1,"rev":2,"files":{"entries/a.md":"${HA}"}}`);
    expect(t.read("changes.jsonl")).toBe("");
    expect(readdirSync(t.rev).sort()).toEqual(["changes.jsonl", "manifest.json", "state.json"]);
  });

  it("prune writes the new floor to state.json, then rewrites the log without the dropped rows", () => {
    const t = setup({ "entries/a.md": "alpha\n" });
    mkdirSync(t.rev, { recursive: true });
    const r2 = row({ rev: 2, ts: 2, path: "entries/a.md", op: "update", contentHash: HA, c: 2 });
    writeFileSync(join(t.rev, "state.json"), '{"v":1,"epoch":"legacyepoch","rev":2,"floor":0}');
    writeFileSync(join(t.rev, "manifest.json"), `{"v":1,"rev":2,"files":{"entries/a.md":"${HA}"}}`);
    writeFileSync(join(t.rev, "changes.jsonl"), row({ rev: 1, ts: 1, path: "entries/a.md", op: "create", contentHash: HA, c: 1 }) + r2);
    t.mk({ now: () => 10 * 86_400_000, retention: { days: 1, maxChanges: 1 } }).init();
    expect(t.read("state.json")).toBe('{"v":1,"epoch":"legacyepoch","rev":2,"floor":1}');
    expect(t.read("changes.jsonl")).toBe(r2);
    expect(readdirSync(t.rev).sort()).toEqual(["changes.jsonl", "manifest.json", "state.json"]);
  });
});
