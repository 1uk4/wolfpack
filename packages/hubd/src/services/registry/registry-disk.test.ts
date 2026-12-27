/** Golden bytes and legacy loading for every file the registry service touches itself (before its disk I/O moves behind ports). Date is faked (seenAt); no random ids reach these files. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRegistry } from "./registry.js";
import { hubRoots, packFile } from "../../ports/layout.js";

const tmp: string[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); // seenAt is stamped from the clock
  vi.setSystemTime(new Date("2026-03-04T05:06:07.000Z"));
});
afterEach(() => {
  vi.useRealTimers();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});
const mkdir = () => {
  const d = mkdtempSync(join(tmpdir(), "hubd-regdisk-"));
  tmp.push(d);
  return d;
};
const side = (dir: string, name: string) => join(dirname(packFile(dir)), name);
const row = (wolf: string, path: string) => ({ workspace: "wp", wolf, path });

describe("registry disk files", () => {
  it("writes registry-instances.json as 2-space JSON with a trailing newline, via .tmp that is renamed away", async () => {
    const dir = mkdir();
    const r = createRegistry({ dataDir: dir });
    await r.setInstances("box", [row("a", "/p1")]);
    const raw = readFileSync(side(dir, "registry-instances.json"), "utf8");
    expect(raw).toBe(
      '{\n  "instances": [\n    {\n      "workspace": "wp",\n      "wolf": "a",\n      "path": "/p1",\n      "id": "box:a:wp",\n      "host": "box",\n      "seenAt": "2026-03-04T05:06:07.000Z"\n    }\n  ]\n}\n',
    );
    expect(readdirSync(dirname(side(dir, "x"))).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("writes a new domain's stub INDEX.md and entries/", async () => {
    const dir = mkdir();
    const r = createRegistry({ dataDir: dir });
    await r.create("domains", { name: "alpha", label: "Alpha" });
    const root = join(hubRoots(dir).kbBase, "domains", "alpha");
    expect(readFileSync(join(root, "INDEX.md"), "utf8")).toBe("# alpha\n\nNo entries yet.\n");
    expect(statSync(join(root, "entries")).isDirectory()).toBe(true);
  });

  it("seeds wolf-cwd.json with the seeded wolf cwd", async () => {
    const dir = mkdir();
    const src = mkdir();
    const wy = join(src, "a.yaml");
    writeFileSync(wy, "name: alpha\nworkspaces: []\ncwd: /tmp/x\n");
    const r = createRegistry({ dataDir: dir, seed: { wolfYamls: [wy] } });
    await r.idle();
    const f = side(dir, "wolf-cwd.json");
    expect(readFileSync(f, "utf8")).toBe('{\n  "alpha": "/tmp/x"\n}\n');
    expect(existsSync(`${f}.tmp`)).toBe(false);
  });

  it("loads a hand-written compact sidecar with its rows", () => {
    const dir = mkdir();
    mkdirSync(dirname(side(dir, "x")), { recursive: true });
    writeFileSync(
      side(dir, "registry-instances.json"),
      JSON.stringify({ instances: [{ id: "box:a:wp", host: "box", wolf: "a", workspace: "wp", path: "/p", seenAt: "2026-01-01T00:00:00.000Z" }] }),
    );
    const r = createRegistry({ dataDir: dir });
    expect(r.instances().map((i) => [i.id, i.path])).toEqual([["box:a:wp", "/p"]]);
  });

  it("moves a corrupt sidecar to registry-instances.json.corrupt with its bytes intact and leaves no .tmp", () => {
    const dir = mkdir();
    mkdirSync(dirname(side(dir, "x")), { recursive: true });
    const f = side(dir, "registry-instances.json");
    writeFileSync(f, "{ not json");
    const r = createRegistry({ dataDir: dir, log: () => {} });
    expect(r.instances()).toEqual([]);
    expect(existsSync(f)).toBe(false);
    expect(readFileSync(`${f}.corrupt`, "utf8")).toBe("{ not json");
  });

  it("starts empty with no files and creates nothing on construction", () => {
    const dir = mkdir();
    const r = createRegistry({ dataDir: dir });
    expect(r.instances()).toEqual([]);
    expect(existsSync(side(dir, "wolf-cwd.json"))).toBe(false);
    expect(existsSync(side(dir, "registry-instances.json"))).toBe(false);
  });
});

describe("registry disk files: update paths and seeds", () => {
  const seeded = (dir: string, yaml = "name: alpha\nworkspaces: []\ncwd: /tmp/x\n") => {
    const wy = join(mkdir(), "a.yaml");
    writeFileSync(wy, yaml);
    return createRegistry({ dataDir: dir, seed: { wolfYamls: [wy] } });
  };

  it("rewrites wolf-cwd.json with the new bytes when a wolf is added or its cwd changes, leaving no .tmp", async () => {
    const dir = mkdir();
    const r = seeded(dir);
    await r.create("hosts", { name: "box" });
    await r.create("wolves", { name: "beta", domains: [], host: "box", workspace: "/b" });
    const f = side(dir, "wolf-cwd.json");
    expect(readFileSync(f, "utf8")).toBe('{\n  "alpha": "/tmp/x",\n  "beta": "/b"\n}\n');
    await r.update("wolves", "alpha", { workspace: "/moved" });
    expect(readFileSync(f, "utf8")).toBe('{\n  "alpha": "/moved",\n  "beta": "/b"\n}\n');
    expect(readdirSync(dirname(f)).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("loads a hand-written compact wolf-cwd.json after a restart", async () => {
    const dir = mkdir();
    await seeded(dir).idle();
    writeFileSync(side(dir, "wolf-cwd.json"), '{"alpha":"/legacy"}');
    const r2 = createRegistry({ dataDir: dir });
    expect((r2.get("wolves", "alpha") as { workspace?: string }).workspace).toBe("/legacy");
  });

  it("keeps an existing INDEX.md byte for byte when the domain is created", async () => {
    const dir = mkdir();
    const root = join(hubRoots(dir).kbBase, "domains", "alpha");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "INDEX.md"), "curated\r\ntext, no newline");
    const r = createRegistry({ dataDir: dir });
    await r.create("domains", { name: "alpha" });
    expect(readFileSync(join(root, "INDEX.md"), "utf8")).toBe("curated\r\ntext, no newline");
  });

  it("reads a minimal domains.yaml and wolf yaml seed", async () => {
    const dir = mkdir();
    const src = mkdir();
    const dy = join(src, "d.yaml");
    writeFileSync(dy, "domains:\n  notes:\n    label: Notes\n    created: 2026-01-02\n");
    const wy = join(src, "w.yaml");
    writeFileSync(wy, "name: gamma\nworkspaces: [notes]\ntools: [coding]\n");
    const r = createRegistry({ dataDir: dir, seed: { domainsYaml: dy, wolfYamls: [wy] } });
    expect(r.list("domains")).toMatchObject([{ name: "notes", label: "Notes", created: "2026-01-02" }]);
    expect(r.list("wolves")).toMatchObject([{ name: "gamma", domains: ["notes"], tools: ["coding"], status: "active" }]);
  });

  it("leaves the instances temp file as <file>.tmp with the full bytes when the rename fails", async () => {
    const dir = mkdir();
    const f = side(dir, "registry-instances.json");
    mkdirSync(f, { recursive: true }); // the target is a directory: rename of the temp file fails
    const r = createRegistry({ dataDir: dir, log: () => {} });
    await expect(r.setInstances("box", [row("a", "/p1")])).rejects.toBeTruthy();
    expect(readFileSync(`${f}.tmp`, "utf8")).toBe(
      '{\n  "instances": [\n    {\n      "workspace": "wp",\n      "wolf": "a",\n      "path": "/p1",\n      "id": "box:a:wp",\n      "host": "box",\n      "seenAt": "2026-03-04T05:06:07.000Z"\n    }\n  ]\n}\n',
    );
  });
});
