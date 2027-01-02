/** wolfd is the one process that runs the legacy readers (F10-5): backfill at start, then at most hourly, never per turn. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readLedger } from "./ledger.js";
import { createUsageIngester, mirroredHosts } from "./ingester.js";

let tmp: string;
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const T = Date.parse("2026-10-20T12:00:00Z");
const msg = {
  role: "assistant",
  provider: "anthropic",
  model: "claude-opus-4-8",
  content: [],
  timestamp: T,
  usage: { input: 10, output: 20, cacheRead: 300, cacheWrite: 40, totalTokens: 370, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.42 } },
};

/** <tmp>/wolves/local/{ranger,howler}: each with one pi session file. */
function tree(): { root: string; den: string; ledger: string } {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "usage-backfill-"));
  const root = path.join(tmp, "wolves");
  for (const wolf of ["ranger", "howler"]) {
    const dir = path.join(root, "local", wolf);
    fs.mkdirSync(path.join(dir, "agent", "sessions", "--cwd--"), { recursive: true });
    fs.mkdirSync(path.join(dir, "den"), { recursive: true });
    fs.writeFileSync(path.join(dir, "wolf.yaml"), `id: ${wolf}\nname: ${wolf}\nruntime: pi\n`);
    const lines = [
      { type: "session", version: 3, id: `s-${wolf}`, timestamp: new Date(T).toISOString(), cwd: "/x" },
      { type: "message", id: "m0", timestamp: new Date(T).toISOString(), message: msg },
    ];
    fs.writeFileSync(path.join(dir, "agent", "sessions", "--cwd--", "a.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  }
  return { root, den: path.join(root, "local", "ranger", "den"), ledger: path.join(tmp, "ledger") };
}

const settle = () => new Promise((r) => setTimeout(r, 150));

describe("mirroredHosts", () => {
  it("lists only real mirror dirs: <host>/<wolf>/den present; archives, dot dirs, local and plain folders are skipped", () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "usage-hosts-"));
    const mk = (rel: string) => fs.mkdirSync(path.join(tmp, rel), { recursive: true });
    mk("vps1/ranger/den");
    mk("_archive/ranger/den");
    mk("foo.archived-1/ranger/den");
    mk(".hidden/ranger/den");
    mk("local/ranger/den");
    mk("knowledge/notes"); // a folder with no <wolf>/den inside
    fs.writeFileSync(path.join(tmp, "stray.txt"), "x");
    expect(mirroredHosts(tmp)).toEqual(["vps1"]);
  });
});

describe("usage backfill from wolfd", () => {
  it("lands this wolf's pi rows once at start, not another wolf's, and a re-run adds no duplicates", async () => {
    const t = tree();
    const mk = () =>
      createUsageIngester({ den: t.den, wolf: "ranger", ledgerDir: t.ledger, backfill: { wolvesRoot: t.root, hosts: [] }, debounceMs: 5, log: () => {} });
    const a = mk();
    a.start();
    await settle();
    a.stop();
    expect(readLedger(t.ledger).map((e) => `${e.wolf}:${e.source}`)).toEqual(["ranger:pi"]);
    const b = mk(); // a wolfd restart backfills again: the ids keep the rows single
    b.start();
    await settle();
    b.stop();
    expect(readLedger(t.ledger)).toHaveLength(1);
  });

  it("leaves no ingest lock behind once a stop in the middle of a run has resolved", async () => {
    const t = tree();
    const ing = createUsageIngester({ den: t.den, wolf: "ranger", ledgerDir: t.ledger, backfill: { wolvesRoot: t.root, hosts: [] }, log: () => {} });
    ing.start();
    const lock = path.join(t.ledger, ".ingest.lock");
    expect(fs.existsSync(lock)).toBe(true);
    await ing.stop();
    expect(fs.existsSync(lock)).toBe(false);
  });

  it("backfills at most once an hour: turns in between run only the den ingest", async () => {
    const t = tree();
    let at = 0;
    const calls: string[] = [];
    const ing = createUsageIngester({
      den: t.den,
      wolf: "ranger",
      ledgerDir: t.ledger,
      backfill: { wolvesRoot: t.root, hosts: [] },
      debounceMs: 1,
      now: () => at,
      log: () => {},
      ingest: async () => void calls.push("den"),
      runBackfill: async () => void calls.push("backfill"),
    });
    ing.start();
    await settle();
    at = 10 * 60_000;
    ing.trigger();
    await settle();
    at = 61 * 60_000;
    ing.trigger();
    await settle();
    ing.stop();
    expect(calls).toEqual(["den", "backfill", "den", "den", "backfill"]);
  });
});
