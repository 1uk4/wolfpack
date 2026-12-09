import { existsSync, mkdirSync, symlinkSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as createHttp } from "node:http";
import { describe, expect, it } from "vitest";
import { densCutover, findWolfDirs } from "./cutover-dens.js";

function fixture(name: string, socket?: string, denOutside = false) {
  const root = mkdtempSync(join(tmpdir(), "dens-"));
  const wolf = join(root, name);
  // wolf.yaml derives den as <wolf>/den; a symlink there is how a den lives outside the wolf dir
  const den = denOutside ? join(root, "elsewhere", "den") : join(wolf, "den");
  mkdirSync(join(den, "memory", "topics"), { recursive: true });
  mkdirSync(wolf, { recursive: true });
  if (denOutside) symlinkSync(den, join(wolf, "den"));
  writeFileSync(join(den, "memory", "topics", "notes.md"), "---\nid: notes\n---\nhello\n");
  writeFileSync(join(wolf, "wolf.yaml"), `name: ${name}\nworkspaces: [ acme ]\nlegacyKey: keep\n${socket ? `serve:\n  socket: ${socket}\n` : ""}den: ${join(wolf, "den")}\n`);
  writeFileSync(join(root, "models.yaml"), "models:\n  main: { model: m1 }\n");
  return { root, den, wolf, backup: join(root, "backup") };
}
const opts = (f: ReturnType<typeof fixture>, verb: "snapshot" | "plan" | "apply" | "verify") => ({
  verb, wolfDirs: [f.wolf], backupDir: f.backup, modelsFrom: join(f.root, "models.yaml"), kbBase: "/kb/base", kbOps: "/kb/ops", log: () => {},
});

describe("cutover dens", () => {
  it("backs up, files untagged topics in the inbox, adds models and KB roots, keeps legacy keys, and a second apply is a no-op", async () => {
    const f = fixture("alpha");
    await densCutover(opts(f, "snapshot"));
    expect(existsSync(join(f.backup, "alpha", "snapshot.tar"))).toBe(true);
    await densCutover(opts(f, "apply"));
    expect(readdirSync(join(f.wolf, "den", "inbox"))).toEqual(["notes.md"]);
    const yaml = readFileSync(join(f.wolf, "wolf.yaml"), "utf8");
    expect(yaml).toContain("legacyKey: keep");
    expect(yaml).toContain("models:");
    expect(readFileSync(join(f.wolf, "den", ".pre-cutover", "memory", "topics", "notes.md"), "utf8")).toBe("---\nid: notes\n---\nhello\n");
    expect(readFileSync(join(f.backup, "checklist.d", "dens-alpha.md"), "utf8")).toContain("memory: { live: true }");
    expect(existsSync(join(f.wolf, ".env"))).toBe(false);
    const logs: string[] = [];
    await densCutover({ ...opts(f, "apply"), log: (m) => logs.push(m) });
    expect(logs.filter((l) => l.includes("skipped")).length).toBe(3);
    await densCutover(opts(f, "verify"));
  });

  it("refuses to snapshot or apply while the wolf answers on its socket", async () => {
    const sock = join(mkdtempSync(join(tmpdir(), "sk-")), "w.sock");
    const srv = createHttp((_q, r) => { r.writeHead(200); r.end("[]"); });
    await new Promise<void>((ok) => srv.listen(sock, ok));
    const f = fixture("ranger", sock);
    await expect(densCutover(opts(f, "snapshot"))).rejects.toThrow(/is running/);
    await expect(densCutover(opts(f, "apply"))).rejects.toThrow(/is running/);
    expect(existsSync(join(f.wolf, "den", "inbox"))).toBe(false);
    srv.close();
    rmSync(sock, { force: true });
  });

  it("snapshots a den outside the wolf dir and refuses apply without a verified den snapshot", async () => {
    const f = fixture("alpha", undefined, true);
    await expect(densCutover(opts(f, "apply"))).rejects.toThrow(/not covered|NOT verified|snapshot/);
    expect(existsSync(join(f.den, "inbox"))).toBe(false);
    await densCutover(opts(f, "snapshot"));
    expect(existsSync(join(f.backup, "alpha", "den-snapshot", "snapshot.tar"))).toBe(true);
    await densCutover(opts(f, "apply"));
    expect(readdirSync(join(f.den, "inbox"))).toEqual(["notes.md"]);
    await densCutover(opts(f, "verify"));
  });

  it("completes a partial .pre-cutover copy before migrating", async () => {
    const f = fixture("alpha");
    writeFileSync(join(f.den, "memory", "topics", "second.md"), "---\nid: second\n---\nbye\n");
    const keep = join(f.den, ".pre-cutover", "memory", "topics");
    mkdirSync(keep, { recursive: true });
    writeFileSync(join(keep, "notes.md"), "---\nid: notes\n---\nhello\n");
    await densCutover(opts(f, "snapshot"));
    await densCutover(opts(f, "apply"));
    expect(readdirSync(keep).sort()).toEqual(["notes.md", "second.md"]);
  });

  it("finds every wolf dir under a wolves root", () => {
    const f = fixture("alpha");
    expect(findWolfDirs([], f.root)).toEqual([f.wolf]);
  });
});
