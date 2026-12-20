/** startSandbox in a shared dev root: the one work server (own / attach / refuse a second writer), librarian on a KB copy. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sandboxPaths, takeSnapshot, type SnapshotSource } from "@wolfpack/engine";
import { startSandbox, type StartWorkServer } from "./sandbox.js";

const dirs: string[] = [];
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), `hsbx-${p}-`));
  dirs.push(d);
  return d;
};
const put = (f: string, t: string) => {
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, t);
};
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c().catch(() => {});
});

function snapshot(opts: { kb?: boolean } = {}): string {
  const src = tmp("src");
  put(join(src, "work/ledger/work-events.jsonl"), "");
  put(join(src, "den/memory/t.md"), "t\n");
  put(join(src, "kb/domains.yaml"), "domains: [wolfpack]\n");
  const source: SnapshotSource = { workDir: join(src, "work"), denDir: join(src, "den"), ...(opts.kb ? { kbBaseDir: join(src, "kb") } : {}) };
  const dev = join(tmp("dev"), "box");
  takeSnapshot({ source, devRoot: dev, denName: "howler-dev" });
  mkdirSync(join(dev, "dens/librarian-dev"), { recursive: true });
  return dev;
}

/** counts starts; each "server" is a stub that answers nothing (these tests never call it) */
function countingStarter(): { start: StartWorkServer; started: number[] } {
  const started: number[] = [];
  return {
    started,
    start: async () => {
      started.push(1);
      return { url: `http://127.0.0.1:${40000 + started.length}`, token: `t${started.length}`, close: async () => {} };
    },
  };
}

describe("startSandbox with the hubd work-server child", { timeout: 20_000 }, () => {
  it("starts the child, publishes the run file, and closing releases the lock and run file (and closing twice is safe)", async () => {
    const dev = snapshot();
    const a = await startSandbox(dev, { wolf: "howler-dev" });
    closers.push(() => a.close());
    expect(existsSync(sandboxPaths(dev).workServerLock)).toBe(true);
    expect(JSON.parse(readFileSync(sandboxPaths(dev).workServerFile, "utf8")).url).toBe(a.resolved.workEndpoint);
    expect(a.env.WORK_TOKEN).toMatch(/^[A-Za-z0-9_-]{43}$/); // a hub device token (32 random bytes, base64url)
    expect((await fetch(`${a.resolved.workEndpoint}/healthz`)).ok).toBe(true);
    await a.close();
    expect(existsSync(sandboxPaths(dev).workServerLock)).toBe(false);
    expect(existsSync(sandboxPaths(dev).workServerFile)).toBe(false);
  });

  it("a live writer that cannot be attached to is never raced: the wolf fails instead of starting a second server", async () => {
    const dev = snapshot();
    put(sandboxPaths(dev).workServerLock, JSON.stringify({ pid: process.ppid })); // another live process holds the ledger, no run file
    await expect(startSandbox(dev, { wolf: "howler-dev" })).rejects.toThrow(/already has a writer/);
  });

  it("a stale lock (dead owner) is taken over", async () => {
    const dev = snapshot();
    const p = sandboxPaths(dev);
    put(p.workServerLock, JSON.stringify({ pid: 2 ** 22 + 777 }));
    put(p.workServerFile, JSON.stringify({ pid: 2 ** 22 + 777, url: "http://127.0.0.1:9", token: "x" }));
    const a = await startSandbox(dev, { wolf: "howler-dev" });
    closers.push(() => a.close());
    expect((await fetch(`${a.resolved.workEndpoint}/healthz`)).ok).toBe(true);
  });
});
