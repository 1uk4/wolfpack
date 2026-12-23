/** Graduating a big feature on a big work ledger must not re-read the whole ledger once per archived child (it froze hubd's loop). */
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({ ledger: 0 }));
vi.mock("node:fs", async (orig) => {
  const real = await orig<typeof import("node:fs")>();
  const wrapped = (p: unknown, ...rest: unknown[]) => {
    if (typeof p === "string" && p.endsWith("work-events.jsonl")) reads.ledger++;
    return (real.readFileSync as (...a: unknown[]) => unknown)(p, ...rest);
  };
  return { ...real, default: { ...real, readFileSync: wrapped }, readFileSync: wrapped };
});

import type { Engine } from "@wolfpack/engine";
import { createWork, workFoldCount } from "@wolfpack/kb-store/client";
import { createHubServer, type HubServer } from "../../server.js";
import { hubRoots } from "../../ports/layout.js";
import { FIXTURE_DOMAIN } from "../../testing/fixture.js";
import { wolfCast } from "../../testing/tokens.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

const engine = {
  usage: { getRecords: () => [], summarize: () => ({}) },
  async call(_step: string, schema: { parse: (v: unknown) => unknown }, opts: { prompt: string }) {
    const id = /WORK ID: (\S+)/.exec(opts.prompt)![1]!;
    return schema.parse({
      contributions: [
        {
          slug: "howto",
          title: "How alpha does it",
          summary: "Alpha ships it with one command.",
          body: `## How\n\nOne command.\n\n## History\n\n- 2026-12-03: shipped the one-command path, because it is simpler (${id})`,
        },
      ],
    });
  },
} as unknown as Engine;

/** A hub with a shipped 12-task feature assigned to alpha, then 10k foreign events appended to its ledger. */
async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "hubd-grad-load-"));
  tmp.push(dir);
  const roots = hubRoots(dir);
  const hub = await createHubServer({ dataDir: dir, authPollMs: 30, curator: { enabled: false, createEngine: () => engine } });
  servers.push(hub);
  const cast = await wolfCast(hub, ["alpha"], FIXTURE_DOMAIN);
  const mk = (b: object) =>
    createWork(roots, { domain: FIXTURE_DOMAIN, assignee: "alpha", stage: "shipped", successCriteria: "it ships", ...b } as never).id as string;
  const feature = mk({ kind: "feature", title: "F" });
  const tasks: string[] = [];
  for (let i = 0; i < 12; i++) tasks.push(mk({ kind: "task", title: `T${i}`, partOf: feature }));
  const ledger = join(dir, "ledger", "work-events.jsonl");
  appendFileSync(
    ledger,
    Array.from({ length: 10000 }, (_, i) => JSON.stringify({ type: "work.noted", id: tasks[0], at: "2026-11-01T00:00:00.000Z", text: `n${i}` })).join("\n") +
      "\n",
  );
  const api = (who: Record<string, string>, method: string, path: string, body?: unknown) =>
    fetch(hub.url + path, { method, headers: { "Content-Type": "application/json", ...who }, body: body === undefined ? undefined : JSON.stringify(body) });
  const preview = async (who: Record<string, string>) => {
    expect((await api(who, "POST", `/v1/work/${feature}/graduation/preview`, {})).status).toBe(202);
    for (let i = 0; i < 400; i++) {
      const s = (await (await api(cast.operator, "GET", `/v1/work/${feature}/graduation`)).json()) as { state: string; preview?: { token: string } };
      if (s.state === "preview_ready") return s.preview!.token;
      if (s.state === "error") throw new Error(JSON.stringify(s));
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error("preview timed out");
  };
  return { hub, cast, api, feature, tasks, ledger, preview };
}

/** Counts ledger-file reads and full folds spent by `run`, then checks the feature and all its tasks got archived. */
async function measured(s: Awaited<ReturnType<typeof setup>>, run: () => Promise<void>) {
  await s.api(s.cast.operator, "GET", `/v1/work/${s.feature}`); // warm the read cache after the foreign append
  const before = readFileSync(s.ledger, "utf-8").split("\n").length;
  reads.ledger = 0;
  const folds0 = workFoldCount();
  await run();
  const used = reads.ledger;
  const foldsUsed = workFoldCount() - folds0;
  const appended = readFileSync(s.ledger, "utf-8")
    .split("\n")
    .slice(before - 1)
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { type: string; id: string; to?: string });
  const archived = appended.filter((e) => e.type === "work.archived").map((e) => e.id);
  expect(archived.sort()).toEqual([s.feature, ...s.tasks].sort());
  return { used, foldsUsed };
}

describe("graduating a 12-task feature on a 10k-event ledger", () => {
  it("direct (owner confirms) reads the ledger file at most once, folds about once per append and archives everything", async () => {
    const s = await setup();
    const token = await s.preview(s.cast.operator);
    const { used, foldsUsed } = await measured(s, async () => {
      expect((await s.api(s.cast.operator, "POST", `/v1/work/${s.feature}/graduation/confirm`, { token })).status).toBe(200);
    });
    expect(used).toBeLessThanOrEqual(1);
    // The loop is blocked by one full fold of the ledger per load: reads between two appends must share one.
    expect(foldsUsed).toBeLessThanOrEqual(17);
  }, 60000);

  it("approve (the owner approves the wolf's filed request) reads the ledger file at most once and folds about once per append", async () => {
    const s = await setup();
    const token = await s.preview(s.cast.wolves.alpha!);
    const filed = (await (await s.api(s.cast.wolves.alpha!, "POST", `/v1/work/${s.feature}/graduation/confirm`, { token })).json()) as {
      result: { requestId: string; status: string };
    };
    expect(filed.result.status).toBe("filed");
    const { used, foldsUsed } = await measured(s, async () => {
      expect((await s.api(s.cast.operator, "POST", `/v1/work/requests/${filed.result.requestId}/approve`)).status).toBe(200);
    });
    expect(used).toBeLessThanOrEqual(1);
    expect(foldsUsed).toBeLessThanOrEqual(17);
  }, 60000);
});
