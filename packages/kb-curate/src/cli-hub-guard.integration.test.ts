/**
 * The wolfpack-kb CLI against a store a running hub owns: every direct write verb refuses, writes nothing and names the
 * alternative; dry runs and non-hub stores behave as before. Cases drive main() in-process (argv, env, exit and output
 * captured) on temp dirs, so none pays a cold CLI compile; one case spawns the real bin to cover the process boundary.
 */
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "./cli-main.js";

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
  return readdirSync(p, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? tree(join(p, e.name)) : [`${join(p, e.name)}:${statSync(join(p, e.name)).size}`]))
    .sort();
}

function cliEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    KB_BASE: join(dir, "base"),
    KB_OPS: join(dir, "ops"),
    WOLF_DEN: join(dir, "den"),
    KB_DEN_LOCAL: join(dir, "den", "kb"),
    WORKERD_CONFIG_DIR: join(dir, "no-workerd"),
    ...extra,
  };
}

class Exit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

/** Run main() in this process: argv and env set, process.exit turned into a thrown code, console output captured. */
async function kb(args: string[], env: Record<string, string> = {}): Promise<{ code: number; out: string; err: string }> {
  const saved = { argv: process.argv, env: { ...process.env } };
  let out = "",
    err = "";
  const fmt = (a: unknown[]) => a.map(String).join(" ") + "\n";
  const spies = [
    vi.spyOn(process, "exit").mockImplementation(((c?: number) => {
      throw new Exit(c ?? 0);
    }) as never),
    vi.spyOn(console, "log").mockImplementation((...a) => {
      out += fmt(a);
    }),
    vi.spyOn(console, "error").mockImplementation((...a) => {
      err += fmt(a);
    }),
    vi.spyOn(process.stdout, "write").mockImplementation(((t: string) => {
      out += t;
      return true;
    }) as never),
  ];
  Object.assign(process.env, cliEnv(env));
  process.argv = ["node", "wolfpack-kb", ...args];
  try {
    await main();
    return { code: 0, out, err };
  } catch (e) {
    if (e instanceof Exit) return { code: e.code, out, err };
    throw e;
  } finally {
    spies.forEach((s) => s.mockRestore());
    process.argv = saved.argv;
    for (const k of Object.keys(process.env)) if (!(k in saved.env)) delete process.env[k];
    Object.assign(process.env, saved.env);
  }
}

describe("wolfpack-kb write verbs on a hub-owned store", () => {
  const verbs: Array<[string[], RegExp]> = [
    [["sweep"], /hub curator/],
    [["reorg"], /hub curator/],
    [["reindex"], /no hub route yet/],
    [["rebuild", "alpha", "--yes"], /hubd rebuild/],
    [["rebuild", "--restore", "20260101T000000Z", "--yes"], /hubd rebuild/],
  ];
  it.each(verbs)("%j exits non-zero, writes nothing and names what to use", async (args, alternative) => {
    holdAsHub(process.pid);
    const before = tree(dir);
    const r = await kb(args);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/running hubd/);
    expect(r.err).toMatch(alternative);
    expect(tree(dir)).toEqual(before);
  });

  it("retire --dry-run still runs against a hub-owned store", async () => {
    holdAsHub(process.pid);
    const r = await kb(["retire", "kb-alpha-AAAAAAA", "--dry-run"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/not found: kb-alpha-AAAAAAA/);
  }, 60_000);

  it("a store whose hub lock names a dead pid is not hub-owned: reindex still writes", async () => {
    holdAsHub(2147483000);
    const r = await kb(["reindex"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^reindex:/m);
    expect(readdirSync(join(dir, "base", "domains", "alpha"))).toContain("INDEX.md");
  });

  it("the real bin exits 1 and names the hub curator (process boundary)", () => {
    holdAsHub(process.pid);
    const r = spawnSync(VITE_NODE, [join(PKG, "src", "cli.ts"), "sweep"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, ...cliEnv() },
      timeout: 60_000,
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/running hubd.*hub curator/s);
  }, 60_000);
});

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
        res.end(
          JSON.stringify({ entries: [{ id: "kb-alpha-AAAAAAA", hash: "sha256:" + "a".repeat(64), restoreFrom: "versions/kb-alpha-AAAAAAA/x-retired.md" }] }),
        );
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    try {
      const before = tree(dir);
      const port = (srv.address() as { port: number }).port;
      const r = await kb(["retire", "kb-alpha-AAAAAAA", "--reason=stale"], { KB_HUB_URL: `http://127.0.0.1:${port}`, KB_OWNER_TOKEN: "tok-owner" });
      expect(r.code).toBe(0);
      expect(r.out).toMatch(/retired kb-alpha-AAAAAAA through the hub/);
      const h = "sha256:" + "a".repeat(64);
      expect(seen).toEqual([
        { url: "/v1/kb/entries/retire", auth: "Bearer tok-owner", body: { ids: ["kb-alpha-AAAAAAA"], reason: "stale" } },
        {
          url: "/v1/kb/entries/retire",
          auth: "Bearer tok-owner",
          body: { ids: ["kb-alpha-AAAAAAA"], reason: "stale", confirm: true, expect: { "kb-alpha-AAAAAAA": h } },
        },
      ]);
      expect(tree(dir)).toEqual(before);
    } finally {
      srv.close();
    }
  });

  it("without hub credentials it exits 1 and says how to set them", async () => {
    holdAsHub(process.pid);
    const r = await kb(["retire", "kb-alpha-AAAAAAA"], { KB_HUB_URL: "", KB_OWNER_TOKEN: "" });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/KB_OWNER_TOKEN/);
  });
});
