import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Engine } from "@wolfpack/engine";
import { writeLayoutMarker } from "@wolfpack/memory";
import { consolidatePool, durableSessionTopics, promoteSessionTopics } from "./consolidation.js";

let den: string;
beforeEach(() => { den = mkdtempSync(join(tmpdir(), "consolidate-filing-")); });
afterEach(() => rmSync(den, { recursive: true, force: true }));

type Obs = { content: string; focus?: { workspace: string }; domain?: string };
function pool(obs: Obs[]): void {
  const dir = join(den, ".memory", "pool");
  mkdirSync(dir, { recursive: true });
  const lines = obs.map((o, i) => JSON.stringify({ timestamp: `2026-12-01T10:0${i}:00Z`, recordedAt: `2026-12-01T10:0${i}:00Z`, ...o }));
  writeFileSync(join(dir, "observations.jsonl"), lines.join("\n") + "\n");
}
/** One scripted answer; records every call. */
function scripted(topics: Array<{ id: string; sources?: string[] }>): { engine: Engine; calls: Array<{ system: string; prompt: string }> } {
  const calls: Array<{ system: string; prompt: string }> = [];
  const engine = {
    call: async (_s: string, schema: { parse: (v: unknown) => unknown }, opts: { system: string; prompt: string }) => {
      calls.push(opts);
      return schema.parse({
        actions: topics.map((t) => ({ sessionTopicId: t.id, action: "create", reasoning: "r", sources: t.sources, result: { id: t.id, title: t.id, summary: "s", body: `body of ${t.id}` } })),
      });
    },
  } as unknown as Engine;
  return { engine, calls };
}
const files = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")).sort() : []);
const fold = (engine: Engine) => consolidatePool({ wolfDen: den, wolfName: "w1", engine, skipClaims: true, workLog: "fold", minObservations: 1, sessionTopics: durableSessionTopics(den) });
const promote = (engine: Engine) => promoteSessionTopics({ wolfDen: den, wolfName: "w1", engine });
const A = (content: string): Obs => ({ content, focus: { workspace: "A" } });

describe("filing at consolidate in a focus den", () => {
  beforeEach(async () => { await writeLayoutMarker(den, new Date()); });

  it("files topics by their cited observations with one model call: focus A, unfocused, all-pack, mixed, bad citation", async () => {
    pool([
      A("a1"), A("a2"),
      { content: "loose" },
      { content: "pack note", domain: "pack" },
      A("a3"), { content: "b1", focus: { workspace: "B" } },
    ]);
    const { engine, calls } = scripted([
      { id: "in-a", sources: ["o1", "o2"] },
      { id: "unfocused", sources: ["o3"] },
      { id: "packy", sources: ["o4"] },
      { id: "mixed", sources: ["o5", "o6"] },
      { id: "bad-cite", sources: ["o99"] },
      { id: "no-cite" },
    ]);
    await fold(engine);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.prompt).toContain("[o1] ");
    expect(calls[0]!.system).toContain('"sources"');
    await promote(engine);
    expect(calls).toHaveLength(1); // promote with no KB never calls the model
    expect(files(join(den, "A", "topics"))).toEqual(["in-a.md"]);
    expect(files(join(den, "pack", "topics"))).toEqual(["packy.md"]);
    expect(files(join(den, "inbox"))).toEqual(["bad-cite.md", "mixed.md", "no-cite.md", "unfocused.md"]);
    expect(files(join(den, "memory", "topics"))).toEqual([]);
  });

  it("does not move an existing workspace topic when a later batch cites another workspace, and never files it twice", async () => {
    pool([A("a1")]);
    await fold(scripted([{ id: "shared", sources: ["o1"] }]).engine);
    await promote(scripted([]).engine);
    pool([{ content: "b1", focus: { workspace: "B" } }]);
    // The session topic is merged by id: the second batch cites only B.
    await fold(scripted([{ id: "shared", sources: ["o1"] }]).engine);
    await promote(scripted([]).engine);
    expect(files(join(den, "A", "topics"))).toEqual(["shared.md"]);
    expect(files(join(den, "B", "topics"))).toEqual([]);
    expect(files(join(den, "inbox"))).toEqual([]);
  });

  it("the direct pool-to-den path files into the cited workspace and keeps the F9a shape across places", async () => {
    pool([A("a1"), A("a2")]);
    const first = scripted([{ id: "direct", sources: ["o1", "o2"] }]);
    await consolidatePool({ wolfDen: den, wolfName: "w1", engine: first.engine, skipClaims: true, workLog: "fold", minObservations: 1 });
    expect(files(join(den, "A", "topics"))).toEqual(["direct.md"]);
    expect(readFileSync(join(den, "A", "topics", "direct.md"), "utf-8")).toContain("place: workspace:A");
    pool([{ content: "loose" }]);
    const second = scripted([]);
    await consolidatePool({ wolfDen: den, wolfName: "w1", engine: second.engine, skipClaims: true, workLog: "fold", minObservations: 1 });
    expect(second.calls[0]!.prompt).not.toContain("body of direct"); // untouched topic in A: an index line only
    expect(second.calls[0]!.prompt).toContain("- direct — ");
  });
});

describe("a legacy den", () => {
  it("is prompted and written exactly as before: no [oN] ids in session mode, topics under memory/topics, no place key", async () => {
    pool([A("a1"), A("a2")]);
    const { engine, calls } = scripted([{ id: "plain", sources: ["o1"] }]);
    await fold(engine);
    expect(calls[0]!.prompt).not.toContain("[o1]");
    expect(calls[0]!.system).not.toContain('"sources"');
    await promote(engine);
    expect(files(join(den, "memory", "topics"))).toEqual(["plain.md"]);
    expect(readFileSync(join(den, "memory", "topics", "plain.md"), "utf-8")).not.toContain("place:");
    expect(existsSync(join(den, "A"))).toBe(false);
    expect(existsSync(join(den, "inbox"))).toBe(false);
  });
});
