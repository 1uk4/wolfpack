import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Engine } from "@wolfpack/engine";
import { writeTopic, readTopics } from "../index.js";
import { consolidatePool, durableSessionTopics, readPool } from "./consolidation.js";
import { buildConsolidationPrompt } from "./consolidation-prompt.js";

let den: string;
let topicsRoot: string;

function pool(n: number): void {
  const dir = join(den, ".memory", "pool");
  mkdirSync(dir, { recursive: true });
  const lines = Array.from({ length: n }, (_, i) => JSON.stringify({ timestamp: `2026-10-20T10:0${i}:00Z`, content: `observation ${i} `.repeat(60) }));
  writeFileSync(join(dir, "observations.jsonl"), lines.join("\n") + "\n");
}
function topic(id: string, summary: string, body: string): void {
  writeTopic(topicsRoot, { id, title: id.toUpperCase(), summary, updated: "2026-10-01 10:00", body });
}
const statePath = () => join(den, "memory", "consolidate-state.json");

type Action = {
  sessionTopicId: string;
  action: "merge" | "create" | "skip";
  reasoning: string;
  result?: { id: string; title: string; summary: string; body: string };
};
/** Records every prompt; answers from `answers` in order (empty actions when it runs out). */
function scripted(answers: Action[][]): { engine: Engine; prompts: string[] } {
  const prompts: string[] = [];
  const engine = {
    call: async (_s: string, schema: { parse: (v: unknown) => unknown }, opts: { prompt: string }) => {
      prompts.push(opts.prompt);
      return schema.parse({ actions: answers.shift() ?? [] });
    },
  } as unknown as Engine;
  return { engine, prompts };
}
const run = (engine: Engine) =>
  consolidatePool({ wolfDen: den, wolfName: "w1", engine, skipClaims: true, workLog: "fold", sessionTopics: durableSessionTopics(den) });

beforeEach(() => {
  den = mkdtempSync(join(tmpdir(), "consolidate-index-"));
  topicsRoot = join(den, ".memory", "sessions", "durable");
});
afterEach(() => rmSync(den, { recursive: true, force: true }));

describe("consolidation sends changed topics in full and the rest as index lines", () => {
  it("with no marker sends every topic in full, no index section", async () => {
    topic("alpha", "About alpha", "alpha body text");
    topic("beta", "About beta", "beta body text");
    pool(6);
    const { engine, prompts } = scripted([[]]);
    await run(engine);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("alpha body text");
    expect(prompts[0]).toContain("beta body text");
    expect(prompts[0]).not.toContain("UNCHANGED TOPICS");
  });

  it("after an edit sends the edited topic in full and the others as one line each, with a fallback for a topic with no summary", async () => {
    topic("alpha", "About alpha", "alpha body text");
    topic("beta", "About beta", "beta body text");
    topic("gamma", "", "\n\nFirst real line of gamma.\nsecond line");
    pool(6);
    await run(scripted([[]]).engine); // first run: marker written
    expect(existsSync(statePath())).toBe(true);

    topic("beta", "About beta", "beta body text EDITED");
    pool(6);
    const { engine, prompts } = scripted([[]]);
    await run(engine);
    const p = prompts[0]!;
    expect(p).toContain("beta body text EDITED");
    expect(p).not.toContain("alpha body text");
    expect(p).not.toContain("second line");
    expect(p).toContain("- alpha — ALPHA: About alpha");
    expect(p).toContain("- gamma — GAMMA: First real line of gamma.");
    expect(p.indexOf("- alpha —")).toBeLessThan(p.indexOf("- gamma —"));
  });

  it("an unchanged den is never resent in full", async () => {
    topic("alpha", "About alpha", "alpha body text");
    pool(6);
    await run(scripted([[]]).engine);
    pool(6);
    const { engine, prompts } = scripted([[]]);
    await run(engine);
    expect(prompts[0]).not.toContain("alpha body text");
    expect(prompts[0]).toContain("- alpha — ALPHA: About alpha");
  });

  it("merging into an index-only topic re-sends it in full once and keeps its body", async () => {
    topic("alpha", "About alpha", "alpha original body");
    pool(6);
    await run(scripted([[]]).engine);
    pool(6);
    const merge = (body: string): Action => ({
      sessionTopicId: "alpha",
      action: "merge",
      reasoning: "r",
      result: { id: "alpha", title: "ALPHA", summary: "About alpha", body },
    });
    const { engine, prompts } = scripted([[merge("blind overwrite")], [merge("alpha original body + new fact")]]);
    await run(engine);
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).not.toContain("alpha original body");
    expect(prompts[1]).toContain("alpha original body");
    expect(readTopics(topicsRoot).find((t) => t.id === "alpha")!.body).toBe("alpha original body + new fact");
  });

  it("a write still aimed at an index-only topic after the rerun is dropped, never applied blind", async () => {
    topic("alpha", "About alpha", "alpha original body");
    topic("beta", "About beta", "beta body");
    pool(6);
    await run(scripted([[]]).engine);
    pool(6);
    const m = (id: string): Action => ({
      sessionTopicId: id,
      action: "merge",
      reasoning: "r",
      result: { id, title: id.toUpperCase(), summary: "s", body: `rewritten ${id}` },
    });
    await run(scripted([[m("alpha")], [m("alpha"), m("beta")]]).engine);
    // the blind drop keeps the whole batch: not even the non-blind alpha write lands
    expect(readTopics(topicsRoot).find((t) => t.id === "alpha")!.body).toBe("alpha original body");
    expect(readTopics(topicsRoot).find((t) => t.id === "beta")!.body).toBe("beta body");
  });

  describe("a blind drop is all-or-nothing and bounded", () => {
    const m = (id: string, body: string): Action => ({
      sessionTopicId: id,
      action: "merge",
      reasoning: "r",
      result: { id, title: id.toUpperCase(), summary: "s", body },
    });
    const blindState = async () => {
      topic("alpha", "About alpha", "alpha original body");
      topic("beta", "About beta", "beta body");
      topic("delta", "About delta", "delta body");
      pool(6);
      await run(scripted([[]]).engine); // marker written
      pool(6);
    };
    const bodyOf = (id: string) => readTopics(topicsRoot).find((t) => t.id === id)!.body;

    it("the first blind drop writes no action and keeps the batch", async () => {
      await blindState();
      await run(scripted([[m("alpha", "x")], [m("alpha", "x"), m("beta", "blind beta")]]).engine);
      expect(bodyOf("alpha")).toBe("alpha original body");
      expect(bodyOf("beta")).toBe("beta body");
      expect((await readPool(den)).length).toBe(6);
    });

    it("the retry sends the topic the model aimed at in full", async () => {
      await blindState();
      await run(scripted([[m("alpha", "x")], [m("beta", "blind beta")]]).engine);
      const { engine, prompts } = scripted([[]]);
      await run(engine);
      expect(prompts[0]).toContain("beta body");
      expect(prompts[0]).not.toContain("alpha original body");
    });

    it("a second consecutive blind drop applies the non-blind actions and drains the pool", async () => {
      await blindState();
      await run(scripted([[m("alpha", "x")], [m("beta", "blind beta")]]).engine);
      // retry: beta is sent in full; the model aims at index-only alpha, and the rerun is blind again on delta
      const create: Action = {
        sessionTopicId: "gamma",
        action: "create",
        reasoning: "r",
        result: { id: "gamma", title: "GAMMA", summary: "s", body: "gamma body" },
      };
      await run(scripted([[m("alpha", "a")], [create, m("delta", "blind delta")]]).engine);
      expect(bodyOf("gamma")).toBe("gamma body");
      expect(bodyOf("delta")).toBe("delta body");
      expect((await readPool(den)).length).toBe(0);
      // lossless: the blind write's content lands in a new topic that names its intended target
      const kept = readTopics(topicsRoot).filter((t) => t.body.includes("blind delta"));
      expect(kept).toHaveLength(1);
      expect(kept[0]!.id).not.toBe("delta");
      expect(kept[0]!.summary).toContain("delta");
    });

    it("a clean run resets the count, so the next blind drop is a first one again", async () => {
      await blindState();
      await run(scripted([[m("alpha", "x")], [m("beta", "blind beta")]]).engine); // count 1
      await run(scripted([[]]).engine); // clean: drains and resets
      expect((await readPool(den)).length).toBe(0);
      pool(6);
      await run(scripted([[m("alpha", "x")], [m("beta", "blind beta")]]).engine);
      expect((await readPool(den)).length).toBe(6);
    });
  });

  it("one session's marker never hides topics from another session or from legacy mode", async () => {
    topic("alpha", "About alpha", "alpha body text");
    pool(6);
    await run(scripted([[]]).engine); // durable session: marker written
    const other = { memoryRoot: join(den, ".memory", "sessions"), sessionId: "other" };
    writeTopic(join(other.memoryRoot, other.sessionId), {
      id: "omega",
      title: "OMEGA",
      summary: "About omega",
      updated: "2026-10-01 10:00",
      body: "omega body text",
    });
    pool(6);
    const s = scripted([[]]);
    await consolidatePool({ wolfDen: den, wolfName: "w1", engine: s.engine, skipClaims: true, workLog: "fold", sessionTopics: other });
    expect(s.prompts[0]).toContain("omega body text");
    expect(s.prompts[0]).not.toContain("UNCHANGED TOPICS");
    // the other session's run did not disturb the durable session's marker
    pool(6);
    const d = scripted([[]]);
    await run(d.engine);
    expect(d.prompts[0]).not.toContain("alpha body text");
    expect(d.prompts[0]).toContain("- alpha — ALPHA: About alpha");
  });

  it("a split part aimed at an index-only topic never overwrites its body", async () => {
    topic("alpha", "About alpha", "alpha original body");
    pool(6);
    await run(scripted([[]]).engine);
    pool(6);
    const part = (id: string): Action => ({
      sessionTopicId: id,
      action: "create",
      reasoning: "r",
      result: { id, title: id.toUpperCase(), summary: "s", body: `part ${id}` },
    });
    const big: Action = {
      sessionTopicId: "gamma",
      action: "create",
      reasoning: "r",
      result: { id: "gamma", title: "GAMMA", summary: "s", body: "x".repeat(8001) },
    };
    await run(scripted([[big], [part("gamma-a"), part("alpha")]]).engine);
    expect(readTopics(topicsRoot).find((t) => t.id === "alpha")!.body).toBe("alpha original body");
  });

  it("a failed run writes no marker and leaves the old one", async () => {
    topic("alpha", "About alpha", "alpha body text");
    pool(6);
    const failing = {
      call: async () => {
        throw new Error("model down");
      },
    } as unknown as Engine;
    await expect(run(failing)).rejects.toThrow("model down");
    expect(existsSync(statePath())).toBe(false);
    expect((await readPool(den)).length).toBe(6);
  });

  it("the pure builder returns exactly the prompt the call carries, and lists full and index ids", async () => {
    topic("alpha", "About alpha", "alpha body text");
    topic("beta", "About beta", "beta body text");
    pool(6);
    await run(scripted([[]]).engine);
    topic("beta", "About beta", "beta EDITED");
    pool(6);
    const observations = await readPool(den);
    const built = buildConsolidationPrompt({ wolfDen: den, sessionTopics: durableSessionTopics(den), observations });
    const { engine, prompts } = scripted([[]]);
    await run(engine);
    expect(built.prompt).toBe(prompts[0]);
    expect(built.full).toEqual(["beta"]);
    expect(built.index).toEqual(["alpha"]);
    expect(built.tokens.total).toBe(built.tokens.system + built.tokens.prompt);
    expect(readFileSync(statePath(), "utf8")).toContain('"hashes"');
  });
});

describe("a damaged pool line does not stop consolidation", () => {
  it("processes the valid observations when one line is NUL-damaged", async () => {
    pool(6);
    const f = join(den, ".memory", "pool", "observations.jsonl");
    writeFileSync(f, "\u0000".repeat(770) + "{torn" + "\n" + readFileSync(f, "utf-8"));
    const { engine, prompts } = scripted([[]]);
    const res = await run(engine);
    expect(prompts).toHaveLength(1);
    expect(res.observationsProcessed).toBeGreaterThan(0);
  });
});
