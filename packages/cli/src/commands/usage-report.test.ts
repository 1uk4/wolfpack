import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usageCmd } from "./usage.js";

/** Pins the `wolfpack usage` table and --json output for one fixed ledger. */
const ev = (o: Record<string, unknown>) =>
  JSON.stringify({
    wolf: "alpha",
    source: "pi",
    use: "main",
    provider: "anthropic",
    billing: "api",
    model: "m1",
    input: 100,
    output: 50,
    cacheRead: 1000,
    cacheWrite: 10,
    costSource: "reported",
    ...o,
  });

const LEDGER =
  [
    ev({ id: "a1", ts: "2026-10-20T12:00:00Z", costUsd: 0.5 }),
    ev({
      id: "a2",
      ts: "2026-10-20T13:00:00Z",
      model: "m2",
      billing: "subscription",
      provider: "acme-llm",
      use: "subagent",
      costUsd: 1.25,
      costSource: "notional",
      input: 2000,
      output: 3000,
    }),
    ev({
      id: "r1",
      ts: "2026-10-21T09:00:00Z",
      wolf: "ranger",
      source: "engine",
      use: "step:observe",
      billing: "openrouter",
      provider: "openrouter",
      costUsd: 0.1,
      costSource: "computed",
    }),
    ev({ id: "r2", ts: "2026-10-21T10:00:00Z", wolf: "ranger", model: "mystery", costSource: "unknown" }),
  ].join("\n") + "\n";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "usage-pin-"));
  fs.writeFileSync(path.join(dir, "2026-10.jsonl"), LEDGER);
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function run(opts: Parameters<typeof usageCmd>[1]): Promise<string> {
  let out = "";
  vi.spyOn(console, "log").mockImplementation((...a) => void (out += a.join(" ") + "\n"));
  vi.spyOn(process.stdout, "write").mockImplementation((s) => ((out += String(s)), true));
  await usageCmd(undefined, { since: "all", ledgerDir: dir, ...opts });
  // oxlint-disable-next-line no-control-regex
  return out.replaceAll(dir, "<ledger>").replace(/\x1b\[[0-9;]*m/g, "");
}

describe("wolfpack usage report", () => {
  it("prices a restated plug-in row with the price override in its environment", async () => {
    const plugin = path.join(dir, "plugins", "acme");
    fs.mkdirSync(plugin, { recursive: true });
    fs.writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ wolfpack: { apiVersion: 1, providers: ["acme-plan"], ownCredentials: true } }));
    vi.stubEnv("WOLFPACK_PLUGINS_DIR", path.join(dir, "plugins"));
    vi.stubEnv("WOLFPACK_USAGE_PRICES", JSON.stringify({ version: "t", models: { m9: { input: 10, output: 0, cacheRead: 0, cacheWrite: 0 } } }));
    const row = ev({
      id: "p1",
      ts: "2026-10-22T00:00:00Z",
      wolf: "beta",
      provider: "acme-plan",
      billing: "acme-plan",
      model: "m9",
      input: 1_000_000,
      costSource: "unknown",
    });
    fs.writeFileSync(path.join(dir, "2026-10.jsonl"), `${row}\n`);
    try {
      expect(await run({ json: true })).toContain('"notionalUsd": 10');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("renders the table by wolf", async () => {
    expect(await run({})).toMatchInlineSnapshot(`
      "
        Model usage — all time, by wolf

        WOLF    CALLS  INPUT  OUTPUT  CACHE READ  CACHE WRITE  TOTAL  COST API  PLUG-IN · EST.  COST OTHER
        alpha       2   2.1k      3k          2k           20   7.2k     $0.50           $1.25       $0.00
        ranger      2    200     100          2k           20   2.3k     $0.10           $0.00       $0.00
        ──────  ─────  ─────  ──────  ──────────  ───────────  ─────  ────────  ──────────────  ──────────
        TOTAL       4   2.3k    3.1k          4k           40   9.5k     $0.60           $1.25       $0.00

        1 call(s) unpriced (model not in the pi-ai catalog)
        ledger: <ledger>
        Cost API = real price paid · Plug-in · est. = API-equivalent of plug-in calls (not paid) · local models are free · the kinds are never summed

      "
    `);
  });
  it("renders the table by model", async () => {
    expect(await run({ by: "model" })).toMatchInlineSnapshot(`
      "
        Model usage — all time, by model

        MODEL    CALLS  INPUT  OUTPUT  CACHE READ  CACHE WRITE  TOTAL  COST API  PLUG-IN · EST.  COST OTHER
        m2           1     2k      3k          1k           10     6k     $0.00           $1.25       $0.00
        m1           2    200     100          2k           20   2.3k     $0.60           $0.00       $0.00
        mystery      1    100      50          1k           10   1.2k     $0.00           $0.00       $0.00
        ───────  ─────  ─────  ──────  ──────────  ───────────  ─────  ────────  ──────────────  ──────────
        TOTAL        4   2.3k    3.1k          4k           40   9.5k     $0.60           $1.25       $0.00

        1 call(s) unpriced (model not in the pi-ai catalog)
        ledger: <ledger>
        Cost API = real price paid · Plug-in · est. = API-equivalent of plug-in calls (not paid) · local models are free · the kinds are never summed

      "
    `);
  });
  it("renders --json by use", async () => {
    expect(await run({ json: true, by: "use" })).toMatchInlineSnapshot(`
      "{
        "by": "use",
        "rows": [
          {
            "key": "subagent",
            "calls": 1,
            "input": 2000,
            "output": 3000,
            "cacheRead": 1000,
            "cacheWrite": 10,
            "totalTokens": 6010,
            "apiUsd": 0,
            "notionalUsd": 1.25,
            "otherUsd": 0,
            "unpriced": 0
          },
          {
            "key": "main",
            "calls": 2,
            "input": 200,
            "output": 100,
            "cacheRead": 2000,
            "cacheWrite": 20,
            "totalTokens": 2320,
            "apiUsd": 0.5,
            "notionalUsd": 0,
            "otherUsd": 0,
            "unpriced": 1
          },
          {
            "key": "step:observe",
            "calls": 1,
            "input": 100,
            "output": 50,
            "cacheRead": 1000,
            "cacheWrite": 10,
            "totalTokens": 1160,
            "apiUsd": 0.1,
            "notionalUsd": 0,
            "otherUsd": 0,
            "unpriced": 0
          }
        ],
        "total": {
          "key": "TOTAL",
          "calls": 4,
          "input": 2300,
          "output": 3150,
          "cacheRead": 4000,
          "cacheWrite": 40,
          "totalTokens": 9490,
          "apiUsd": 0.6,
          "notionalUsd": 1.25,
          "otherUsd": 0,
          "unpriced": 1
        }
      }
      "
    `);
  });
});
