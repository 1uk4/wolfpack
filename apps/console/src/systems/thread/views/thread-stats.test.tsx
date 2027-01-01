import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { V1ClientError } from "@wolfpack/client/browser";
import { mountView, text, unmountView } from "../../../testing/mount-view.tsx";

const { ThreadStats } = await import("./thread-stats.tsx");

afterEach(unmountView);

const sums = (o: object) => ({
  calls: 9,
  input: 0,
  output: 38_000,
  cacheRead: 0,
  cacheWrite: 0,
  apiUsd: 0,
  notionalUsd: 0,
  otherUsd: 0,
  unpriced: 0,
  ...o,
});
const SPLIT = {
  total: sums({ apiUsd: 41 }),
  own: sums({ apiUsd: 16 }),
  helperCount: 94,
  byAgent: [],
  byTask: [],
  today: "2027-01-01",
  byDay: [{ day: "2027-01-01", sums: sums({ apiUsd: 16 }) }],
  topHelpers: [],
  partial: false,
};
const COST = { input: 1200, output: 340, cacheRead: 0, cacheWrite: 0, calls: 7, usd: 0.43, partial: false };
const CONTEXT = { tokens: 173_000, window: 1_000_000, startAt: 200_000, compactions: { count: 0 }, compacting: false };
const TASKS = { shipped: 3, total: 5, graph: { nodes: ["done", "done", "done", "doing", "todo"].map((status, i) => ({ id: `t${i}`, status })), edges: [] } };

const api = (split: unknown) => ({
  threads: {
    cost: async () => COST,
    costSplit: async () => {
      if (split instanceof Error) throw split;
      return split;
    },
  },
});
const mount = (kind: "home" | "feature" | "helper", split: unknown = SPLIT, tasks?: unknown) =>
  mountView(<ThreadStats threadId="alpha/t1" kind={kind} context={CONTEXT as never} tasks={(tasks ?? null) as never} activeHelpers={2} />, {
    hash: "#/",
    api: api(split),
  });
const cells = (host: Element) => [...host.querySelectorAll("[data-cell]")].map((c) => `${c.getAttribute("data-cell")}: ${text(c).replace(/\s+/g, " ").trim()}`);

describe("ThreadStats", () => {
  it("home: total with helpers, today, tokens out, helpers and context", async () => {
    const m = await mount("home");
    assert.deepEqual(cells(m.host), [
      "cost: Cost$41.00",
      "today: Today$16.00",
      "tokens: Tokens out38k",
      "helpers: Helpers2 active / 94",
      "context: Context17% 173k / 1M",
    ]);
    assert.equal(m.host.querySelector("button"), null);
  });

  it("feature: tasks with one segment each instead of today", async () => {
    const m = await mount("feature", SPLIT, TASKS);
    assert.equal(cells(m.host)[1], "tasks: Tasks3 / 5");
    assert.equal(m.host.querySelectorAll("[data-cell=tasks] i").length, 5);
  });

  it("helper: its own cost, tokens and context, with no helper split", async () => {
    const m = await mount("helper");
    assert.deepEqual(cells(m.host), ["cost: Cost$0.43", "tokens: Tokens out340", "context: Context17% 173k / 1M"]);
  });

  it("a wolf without the split: the plain figure, and no today or helper total", async () => {
    const m = await mount("home", new V1ClientError("not_found", "no route"));
    assert.deepEqual(cells(m.host), ["cost: Cost$0.43", "tokens: Tokens out340", "helpers: Helpers2 active", "context: Context17% 173k / 1M"]);
  });
});
