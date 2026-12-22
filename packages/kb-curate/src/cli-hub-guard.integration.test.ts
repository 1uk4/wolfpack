/**
 * The wolfpack-kb CLI against a store a running hub owns: every direct write verb refuses, writes nothing and names the
 * alternative; dry runs and non-hub stores behave as before. Runs the real CLI source in a child process on temp dirs.
 */
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");
const VITE_NODE = join(PKG, "node_modules", ".bin", "vite-node");

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kb-cli-guard-"));
  mkdirSync(join(dir, "base", "domains", "alpha"), { recursive: true });
  mkdirSync(join(dir, "ops"), { recursive: true });
  mkdirSync(join(dir, "den", "kb"), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function holdAsHub(pid: number): void {
  mkdirSync(join(dir, "den", "kb", "run"), { recursive: true });
  writeFileSync(join(dir, "den", "kb", "run", "kb-writer.lock"), JSON.stringify({ pid, startedAt: "x" }));
}

function tree(p: string): string[] {
  return readdirSync(p, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? tree(join(p, e.name)) : [`${join(p, e.name)}:${statSync(join(p, e.name)).size}`])).sort();
}

function kb(...args: string[]) {
  const r = spawnSync(VITE_NODE, [join(PKG, "src", "cli.ts"), ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, KB_BASE: join(dir, "base"), KB_OPS: join(dir, "ops"), WOLF_DEN: join(dir, "den"), KB_DEN_LOCAL: join(dir, "den", "kb") },
    timeout: 60_000,
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe("wolfpack-kb write verbs on a hub-owned store", () => {
  const verbs: Array<[string[], RegExp]> = [
    [["sweep"], /hub curator/],
    [["reorg"], /hub curator/],
    [["reindex"], /no hub route yet/],
    [["rebuild", "alpha", "--yes"], /hubd rebuild/],
    [["rebuild", "--restore", "20260101T000000Z", "--yes"], /hubd rebuild/],
  ];
  it.each(verbs)("%j exits non-zero, writes nothing and names what to use", (args, alternative) => {
    holdAsHub(process.pid);
    const before = tree(dir);
    const r = kb(...args);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/running hubd/);
    expect(r.err).toMatch(alternative);
    expect(tree(dir)).toEqual(before);
    // Each case cold-starts vite-node and compiles the CLI source (seconds on a loaded runner); the default 5 s is
    // below that. 60 s matches the spawnSync timeout in kb(), so a hang still fails there first.
  }, 60_000);

  it("retire --dry-run still runs against a hub-owned store", () => {
    holdAsHub(process.pid);
    const r = kb("retire", "kb-alpha-AAAAAAA", "--dry-run");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/not found: kb-alpha-AAAAAAA/);
  }, 60_000);

  it("a store whose hub lock names a dead pid is not hub-owned: reindex still writes", () => {
    holdAsHub(2147483000);
    const r = kb("reindex");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^reindex:/m);
    expect(readdirSync(join(dir, "base", "domains", "alpha"))).toContain("INDEX.md");
  }, 60_000);
});

/** The CLI as an async child process (the test process must stay free to serve the stub hub). */
function kbAsync(env: Record<string, string>, ...args: string[]): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((done) => {
    const p = spawn(VITE_NODE, [join(PKG, "src", "cli.ts"), ...args], {
      cwd: dir,
      env: { ...process.env, KB_BASE: join(dir, "base"), KB_OPS: join(dir, "ops"), WOLF_DEN: join(dir, "den"), KB_DEN_LOCAL: join(dir, "den", "kb"), WORKERD_CONFIG_DIR: join(dir, "no-workerd"), ...env },
    });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => done({ code, out, err }));
  });
}

describe("wolfpack-kb retire on a hub-owned store goes through the hub", () => {
  it("previews, then confirms with the preview hashes, sending the token and reason, and writes nothing locally", async () => {
    holdAsHub(process.pid);
    const seen: Array<{ url?: string; auth?: string; body: unknown }> = [];
    const srv = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(raw) });
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ entries: [{ id: "kb-alpha-AAAAAAA", hash: "sha256:" + "a".repeat(64), restoreFrom: "versions/kb-alpha-AAAAAAA/x-retired.md" }] }));
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    try {
      const before = tree(dir);
      const port = (srv.address() as { port: number }).port;
      const r = await kbAsync({ KB_HUB_URL: `http://127.0.0.1:${port}`, KB_OWNER_TOKEN: "tok-owner" }, "retire", "kb-alpha-AAAAAAA", "--reason=stale");
      expect(r.code).toBe(0);
      expect(r.out).toMatch(/retired kb-alpha-AAAAAAA through the hub/);
      const h = "sha256:" + "a".repeat(64);
      expect(seen).toEqual([
        { url: "/v1/kb/entries/retire", auth: "Bearer tok-owner", body: { ids: ["kb-alpha-AAAAAAA"], reason: "stale" } },
        { url: "/v1/kb/entries/retire", auth: "Bearer tok-owner", body: { ids: ["kb-alpha-AAAAAAA"], reason: "stale", confirm: true, expect: { "kb-alpha-AAAAAAA": h } } },
      ]);
      expect(tree(dir)).toEqual(before);
    } finally {
      srv.close();
    }
  }, 60_000);

  it("without hub credentials it exits 1 and says how to set them", async () => {
    holdAsHub(process.pid);
    const r = await kbAsync({ KB_HUB_URL: "", KB_OWNER_TOKEN: "" }, "retire", "kb-alpha-AAAAAAA");
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/KB_OWNER_TOKEN/);
  }, 60_000);
});
