import { describe, expect, it } from "vitest";
import type { ActivityHistoryPage, HubEvent, PackGraph } from "@wolfpack/protocol";
import { activityCmd, graphCmd, parseTarget, parseTime, type GraphActivityClient } from "./graph-activity.js";

const GRAPH: PackGraph = {
  v: 1,
  pack: "demo",
  at: 1,
  nodes: [
    { id: "mach:alpha", kind: "machine", label: "alpha" },
    { id: "thr:t1", kind: "thread", label: "Fix tests", status: "active", counts: { waiting: 2 } },
    { id: "thr:t2", kind: "thread", label: "Docs", status: "idle" },
  ],
  edges: [{ from: "mach:alpha", to: "thr:t1", kind: "hosts" }],
};
const ev = (type: string, data: object = {}) => ({ id: "e", type, at: "2026-12-01T00:00:00Z", actor: { kind: "hub" }, data }) as unknown as HubEvent;
const row = (id: string, ts: number, verb = "bound") => ({
  source: "activity" as const,
  id,
  ts,
  verb,
  actor: { kind: "wolf" as const, wolf: "ranger" },
  target: { kind: "work-item" as const, id: "abc" },
  workspace: "acme",
});

function fake(opts: { pages?: ActivityHistoryPage[]; events?: HubEvent[] } = {}) {
  const graphCalls: unknown[] = [];
  const histCalls: Record<string, unknown>[] = [];
  const pages = [...(opts.pages ?? [])];
  const client: GraphActivityClient = {
    getGraph: async (o) => (graphCalls.push(o), GRAPH),
    getActivityHistory: async (q) => (histCalls.push({ ...q }), pages.shift() ?? { items: [], next: null }),
    async *watchHubEvents() {
      for (const e of opts.events ?? []) yield e;
    },
  };
  return { client, graphCalls, histCalls };
}

describe("wolfpack graph", () => {
  it("passes the workspace to getGraph and prints counts per kind, then nodes grouped by kind", async () => {
    const f = fake();
    let out = "";
    await graphCmd({ client: f.client, write: (s) => (out += s) }, { workspace: "acme" });
    expect(f.graphCalls).toEqual([{ workspace: "acme" }]);
    expect(out).toContain("3 nodes, 1 edges");
    expect(out).toContain("thread 2");
    expect(out).toMatch(/thr:t1\s+Fix tests\s+active\s+waiting=2/);
    expect(out.indexOf("machine")).toBeLessThan(out.indexOf("thr:t1"));
  });

  it("--json prints exactly the PackGraph", async () => {
    let out = "";
    await graphCmd({ client: fake().client, write: (s) => (out += s) }, { json: true });
    expect(JSON.parse(out)).toEqual(GRAPH);
  });

  it("--watch refetches on hub changes and resync, ignores unrelated events", async () => {
    const f = fake({ events: [ev("usage.summary"), ev("kb.changed"), ev("resync")] });
    await graphCmd({ client: f.client, write: () => {} }, { watch: true });
    expect(f.graphCalls.length).toBe(3); // initial + 2
  });
});

describe("wolfpack activity", () => {
  it("maps the flags to the history query and pages by cursor up to --limit", async () => {
    const f = fake({
      pages: [
        { items: [row("a", 3), row("b", 2)], next: "c1" },
        { items: [row("c", 1), row("d", 0)], next: "c2" },
      ],
    });
    let out = "";
    await activityCmd(
      { client: f.client, write: (s) => (out += s), now: () => Date.parse("2026-12-02T00:00:00Z") },
      {
        verb: "bound",
        actor: "ranger",
        target: "work:abc",
        workspace: "acme",
        since: "1d",
        until: "2026-12-01T12:00:00Z",
        limit: 3,
      },
    );
    const base = {
      verb: "bound",
      actor: "ranger",
      targetKind: "work-item",
      targetId: "abc",
      workspace: "acme",
      since: Date.parse("2026-12-01T00:00:00Z"),
      until: Date.parse("2026-12-01T12:00:00Z"),
    };
    expect(f.histCalls).toEqual([
      { ...base, limit: 3 },
      { ...base, limit: 1, cursor: "c1" },
    ]);
    expect(out.trim().split("\n").length).toBe(3);
    expect(out.split("\n")[0]).toBe("1970-01-01T00:00:00.003Z  wolf:ranger  bound  work-item:abc  acme");
  });

  it("--json prints the rows array", async () => {
    const f = fake({ pages: [{ items: [row("a", 3)], next: null }] });
    let out = "";
    await activityCmd({ client: f.client, write: (s) => (out += s) }, { json: true });
    expect(JSON.parse(out)).toEqual([row("a", 3)]);
  });

  it("--follow prints rows for each activity.recorded event once", async () => {
    const f = fake({
      pages: [
        { items: [row("a", 1)], next: null },
        { items: [row("b", 2), row("a", 1)], next: null },
      ],
      events: [ev("usage.summary"), ev("activity.recorded", { recordId: "b", verb: "bound" })],
    });
    let out = "";
    await activityCmd({ client: f.client, write: (s) => (out += s) }, { follow: true });
    const lines = out.trim().split("\n");
    expect(lines.length).toBe(2);
    expect(lines[1]).toContain("1970-01-01T00:00:00.002Z");
  });
});

describe("parsers", () => {
  it("parses a target as a graph id or kind:id", () => {
    expect(parseTarget("ent:x1")).toEqual({ targetKind: "kb-entry", targetId: "x1" });
    expect(parseTarget("machine:alpha")).toEqual({ targetKind: "machine", targetId: "alpha" });
    expect(() => parseTarget("nonsense")).toThrow(/--target/);
  });
  it("parses relative and ISO times", () => {
    expect(parseTime("2h", 10_000_000)).toBe(10_000_000 - 7_200_000);
    expect(parseTime("2026-12-01T00:00:00Z", 0)).toBe(1796083200000);
    expect(() => parseTime("soon", 0)).toThrow(/time/);
  });
});
