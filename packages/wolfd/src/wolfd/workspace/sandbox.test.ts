/** startSandbox in a shared dev root: the one work server (own / attach / refuse a second writer), librarian on a KB copy. */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { takeSnapshot, type SnapshotSource } from "@wolfpack/engine";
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

describe("startSandbox: dens and KB", () => {
  it("each wolf gets its own den and the shared KB copy as KB_BASE", async () => {
    const dev = snapshot({ kb: true });
    const { start } = countingStarter();
    const a = await startSandbox(dev, { startWorkServer: start, wolf: "librarian-dev" });
    closers.push(() => a.close());
    expect(a.env.WOLF_DEN).toBe(join(dev, "dens/librarian-dev"));
    expect(a.env.KB_BASE).toBe(join(dev, "kb-base"));
    expect(a.env.KB_OPS).toBe(join(dev, "ops"));
    expect(a.env.KB_DEN_LOCAL).toBe(join(dev, "dens/librarian-dev/kb"));
  });

  it("closing the sandbox twice closes its work server exactly once", async () => {
    const dev = snapshot();
    let closed = 0;
    const start: StartWorkServer = async () => ({
      url: "http://127.0.0.1:45999",
      token: "t",
      close: async () => {
        closed++;
      },
    });
    const a = await startSandbox(dev, { startWorkServer: start, wolf: "howler-dev" });
    await a.close();
    await a.close();
    expect(closed).toBe(1);
  });
});

describe("startSandbox: librarian only on a KB copy", () => {
  it("is refused when the snapshot has no kb-base, before any server starts", async () => {
    const dev = snapshot();
    const c = countingStarter();
    await expect(startSandbox(dev, { startWorkServer: c.start, wolf: "librarian-dev", librarian: true })).rejects.toThrow(/librarian.*KB copy/);
    expect(c.started).toHaveLength(0);
  });

  it("is allowed with a kb-base copy: KB_BASE, KB_OPS and the den-local state are all inside the root", async () => {
    const dev = snapshot({ kb: true });
    const a = await startSandbox(dev, { startWorkServer: countingStarter().start, wolf: "librarian-dev", librarian: true });
    closers.push(() => a.close());
    for (const k of ["KB_BASE", "KB_OPS", "KB_DEN_LOCAL", "WOLF_DEN"]) expect(a.env[k].startsWith(dev)).toBe(true);
  });
});
