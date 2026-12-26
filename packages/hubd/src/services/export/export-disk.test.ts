/** exportHub / importHub: the exact archive members and manifest bytes, the modes they set, tmp leftovers, and a legacy archive (registry.json, no idempotency file). */
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readTar, writeTar } from "../../adapters/tar.js";
import { exportHub, importHub } from "./export.js";

const tmp: string[] = [];
const mk = () => {
  const d = mkdtempSync(join(tmpdir(), "hubd-export-disk-"));
  tmp.push(d);
  return d;
};
afterEach(() => {
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});
const put = (root: string, rel: string, text: string) => {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const mode = (p: string) => statSync(p).mode & 0o777;
const NOW = () => new Date("2026-10-02T03:04:05.678Z");

function source() {
  const dir = mk();
  put(dir, "pack/pack.yaml", "version: 1\n");
  put(dir, "link/work-idempotency.jsonl", '{"k":"t1:a","s":201}\n');
  put(dir, "kb/base/domains/alpha/entries/kb-alpha-aaaaaaa.md", "---\nid: kb-alpha-aaaaaaa\n---\nLegacy, no final newline");
  put(dir, "kb-rev/alpha/state.json", '{"revision":3,"epoch":"old","floor":1}');
  put(dir, "stray.txt", "not exported\n");
  return dir;
}

describe("export / import disk bytes", () => {
  it("writes a 0600 tar whose manifest and members are exactly these bytes, and leaves no tmp file next to it", () => {
    const out = join(mk(), "hub.tar");
    const { skipped } = exportHub({ dataDir: source(), out, now: NOW });
    expect(mode(out)).toBe(0o600);
    expect(readdirSync(join(out, ".."))).toEqual(["hub.tar"]);
    const entries = readTar(readFileSync(out));
    expect(skipped).toEqual(["run", "stray.txt"]);
    const f = (path: string, size: number, sha256: string) => `    {\n      "path": "${path}",\n      "size": ${size},\n      "sha256": "${sha256}"\n    }`;
    expect(entries[0]!.data.toString("utf8")).toBe(
      `{\n  "formatVersion": 1,\n  "createdAt": "2026-10-02T03:04:05.678Z",\n  "lastEventSequence": 0,\n  "kbLedgerLines": 0,\n  "files": [\n${[
        f("kb-rev/alpha/state.json", 38, "d9ee6e08d3362d6fb89b52422df9b9097c6bc110f7f70e3eb1ca5821dc4bec1c"),
        f("kb/base/domains/alpha/entries/kb-alpha-aaaaaaa.md", 53, "54f278b20ff9d967aed1f83b16c806f0a1567f126a8219127f683967c23d8f78"),
        f("link/work-idempotency.jsonl", 21, "648d47709e90a5e25b0ec1d67bdd66ac423a4fe457c54ab75e36358206a3dca5"),
        f("pack/pack.yaml", 11, "09bfcc6a14b83e2192b8673677725c84883ee9cd0c70e45c9ec09daa8f2b2847"),
      ].join(
        ",\n",
      )}\n  ],\n  "dirs": [\n    "kb-rev",\n    "kb-rev/alpha",\n    "kb/base",\n    "kb/base/domains",\n    "kb/base/domains/alpha",\n    "kb/base/domains/alpha/entries"\n  ]\n}\n`,
    );
    expect(entries.slice(1).map((e) => [e.path, e.type, e.data.toString("utf8")])).toEqual([
      ["kb-rev", "dir", ""],
      ["kb-rev/alpha", "dir", ""],
      ["kb/base", "dir", ""],
      ["kb/base/domains", "dir", ""],
      ["kb/base/domains/alpha", "dir", ""],
      ["kb/base/domains/alpha/entries", "dir", ""],
      ["kb-rev/alpha/state.json", "file", '{"revision":3,"epoch":"old","floor":1}'],
      ["kb/base/domains/alpha/entries/kb-alpha-aaaaaaa.md", "file", "---\nid: kb-alpha-aaaaaaa\n---\nLegacy, no final newline"],
      ["link/work-idempotency.jsonl", "file", '{"k":"t1:a","s":201}\n'],
      ["pack/pack.yaml", "file", "version: 1\n"],
    ]);
  });

  it("leaves a pack skill write's temp leftover out and reports it as skipped", () => {
    const dir = source();
    put(dir, "pack-skills/notes.json", "{}\n");
    put(dir, "pack-skills/notes.json.123.0a1b2c3d.tmp", "{");
    const { manifest, skipped } = exportHub({ dataDir: dir, out: join(mk(), "hub.tar"), now: NOW });
    expect(manifest.files.map((f) => f.path).filter((p) => p.startsWith("pack-skills/"))).toEqual(["pack-skills/notes.json"]);
    expect(skipped).toContain("pack-skills/notes.json.123.0a1b2c3d.tmp");
  });

  it("imports into a new path: files 0644 (idempotency 0600), dirs 0755, state.json keeps its fields with a new epoch, no .import- leftover", () => {
    const out = join(mk(), "hub.tar");
    exportHub({ dataDir: source(), out, now: NOW });
    const parent = mk();
    const target = join(parent, "hub");
    importHub({ dataDir: target, in: out });
    expect(readFileSync(join(target, "kb/base/domains/alpha/entries/kb-alpha-aaaaaaa.md"), "utf8")).toBe(
      "---\nid: kb-alpha-aaaaaaa\n---\nLegacy, no final newline",
    );
    expect(readFileSync(join(target, "link/work-idempotency.jsonl"), "utf8")).toBe('{"k":"t1:a","s":201}\n');
    expect(mode(join(target, "link/work-idempotency.jsonl"))).toBe(0o600);
    expect(mode(join(target, "pack/pack.yaml"))).toBe(0o644);
    expect(mode(join(target, "kb-rev/alpha"))).toBe(0o755);
    expect(mode(target)).toBe(0o755);
    const st = JSON.parse(readFileSync(join(target, "kb-rev/alpha/state.json"), "utf8"));
    expect({ ...st, epoch: undefined }).toEqual({ revision: 3, floor: 1 });
    expect(st.epoch).toMatch(/^[0-9a-f]{16}$/);
    expect(readdirSync(parent)).toEqual(["hub"]);
  });

  it("imports a legacy archive (registry/registry.json, no idempotency file) into an existing empty dir, dropping the registry and keeping the dir's mode", () => {
    const manifest = {
      formatVersion: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      lastEventSequence: 0,
      kbLedgerLines: 0,
      files: [
        { path: "pack/pack.yaml", size: 11, sha256: "" },
        { path: "registry/registry.json", size: 2, sha256: "" },
      ],
      dirs: ["pack", "registry"],
    };
    const sha = (s: string) => createHash("sha256").update(s).digest("hex");
    manifest.files[0]!.sha256 = sha("version: 1\n");
    manifest.files[1]!.sha256 = sha("{}");
    const tar = join(mk(), "old.tar");
    writeFileSync(
      tar,
      writeTar([
        { path: "manifest.json", type: "file", data: Buffer.from(JSON.stringify(manifest)) },
        { path: "pack", type: "dir", data: Buffer.alloc(0) },
        { path: "registry", type: "dir", data: Buffer.alloc(0) },
        { path: "pack/pack.yaml", type: "file", data: Buffer.from("version: 1\n") },
        { path: "registry/registry.json", type: "file", data: Buffer.from("{}") },
      ]),
    );
    const target = mk();
    chmodSync(target, 0o750);
    importHub({ dataDir: target, in: tar });
    expect(mode(target)).toBe(0o750);
    expect(readFileSync(join(target, "pack/pack.yaml"), "utf8")).toBe("version: 1\n");
    expect(readdirSync(target).sort()).toEqual(["pack", "registry"]);
    expect(readdirSync(join(target, "registry"))).toEqual([]);
  });

  it("a refused import into a non-empty dir leaves it as it was and no .import- dir beside it", () => {
    const out = join(mk(), "hub.tar");
    exportHub({ dataDir: source(), out, now: NOW });
    const parent = mk();
    const target = join(parent, "hub");
    put(target, "keep.txt", "mine\n");
    expect(() => importHub({ dataDir: target, in: out })).toThrow(/not empty/);
    expect(readdirSync(target)).toEqual(["keep.txt"]);
    expect(readdirSync(parent)).toEqual(["hub"]);
  });
});
