import { describe, expect, it } from "vitest";
import type { V1Api } from "@wolfpack/client";
import { COMMANDS } from "../cli/table.js";
import { usageCmd } from "./usage.js";
import { usageHubCmd } from "./usage-hub.js";

const M = { calls: 2, input: 1500, output: 50, cacheRead: 0, cacheWrite: 0, apiUsd: 0, notionalUsd: 1.5, otherUsd: 0, unpriced: 0 };

function stub() {
  const queries: unknown[] = [];
  const client = {
    usage: { stats: async (a: { query: unknown }) => (queries.push(a.query), { by: "machine", groups: [{ key: "alpha", ...M }], total: M }) },
  } as unknown as V1Api;
  return { client, queries };
}

describe("usage hub", () => {
  it("reads usage.stats with the window as a UTC day, the wolf filter and the grouping, and prints the groups", async () => {
    const { client, queries } = stub();
    let out = "";
    await usageHubCmd(client, "ranger", { since: "2026-12-01", by: "machine" }, (s) => (out += s));
    expect(queries).toEqual([{ by: "machine", since: "2026-12-01", wolf: "ranger" }]);
    expect(out).toContain("alpha");
    expect(out).toContain("$1.50");
    expect(out).toContain("1.5k");
  });

  it("shows a local-only group as local · free, with no dollar amounts", async () => {
    const L = { ...M, notionalUsd: 0 };
    const client = { usage: { stats: async () => ({ by: "machine", groups: [{ key: "mac", ...L }], total: L }) } } as unknown as V1Api;
    let out = "";
    await usageHubCmd(client, undefined, { by: "machine" }, (s) => (out += s));
    expect(out).toContain("local · free");
    expect(out).not.toContain("$0.00");
  });

  it("names a project by its title, else its key", async () => {
    const groups = [
      { key: "work-acme-1", title: "Faster search", ...M },
      { key: "(none)", title: null, ...M },
    ];
    const client = { usage: { stats: async () => ({ by: "project", groups, total: M }) } } as unknown as V1Api;
    let out = "";
    await usageHubCmd(client, undefined, { by: "project" }, (s) => (out += s));
    expect(out).toContain("Faster search");
    expect(out).not.toContain("work-acme-1");
    expect(out).toContain("(none)");
  });

  it("rejects a grouping the hub does not know, before any call", async () => {
    const { client, queries } = stub();
    await expect(usageHubCmd(client, undefined, { by: "billing" }, () => {})).rejects.toThrow(/--by/);
    expect(queries).toEqual([]);
  });
});

describe("usage ingest is gone", () => {
  it("the usage command has no --no-ingest flag, and \`usage ingest\` fails pointing at wolfd instead of reading any source", async () => {
    const usage = COMMANDS.find((c) => c.group === "usage")!;
    expect(usage.flags.map((f) => f.name)).toEqual(["since", "by", "thread"]);
    await expect(usageCmd("ingest", {})).rejects.toThrow(/wolfd ingests/);
  });

  it("prints a dash for a split an older hub did not send, without throwing", async () => {
    const O = { calls: 2, input: 1500, output: 50, cacheRead: 0, cacheWrite: 0, unpriced: 0 };
    const client = { usage: { stats: async () => ({ by: "machine", groups: [{ key: "old", ...O }], total: O }) } } as unknown as V1Api;
    let out = "";
    await usageHubCmd(client, undefined, { by: "machine" }, (s) => (out += s));
    expect(out).toContain("old");
    expect(out).not.toContain("NaN");
  });
});
