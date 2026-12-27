/** The core system maps: valid, every cited prompt exists, every model call names a real engine step, and the route serves them. */
import { rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROMPTS } from "@wolfpack/agents";
import { ENGINE_STEPS, STEP_TIERS } from "@wolfpack/engine";
import { CORE_SYSTEM_MAPS, HUB_PROMPT_IDS, parseSystemMap } from "@wolfpack/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { memoryPromptDefs } from "@wolfpack/memory/consolidation";
import { readOnlyCatalog } from "@wolfpack/prompts";
import { ScriptedEngine } from "./testing/scripted-engine.js";
import { WolfServer } from "./server.js";

const known = new Set<string>([
  ...readOnlyCatalog({ blocks: [], tools: [] }).map((e) => e.id),
  ...PROMPTS.map((p) => p.id),
  ...memoryPromptDefs().map((p) => p.id),
]);
const nodes = CORE_SYSTEM_MAPS.flatMap((m) => [...m.modelCalls, ...m.codeSteps, ...m.actors].map((n) => ({ map: m.id, n })));

describe("core system maps", () => {
  it("has the seven maps and each passes parseSystemMap", () => {
    expect(CORE_SYSTEM_MAPS.map((m) => m.id)).toEqual(["memory", "kb-curator", "turn-assembly", "sub-agents", "work-items", "crawl", "voice"]);
    for (const m of CORE_SYSTEM_MAPS) expect(() => parseSystemMap(m), m.id).not.toThrow();
  });
  it("gives every map its triggers as real nodes with an edge out, and memory has the four chains", () => {
    for (const m of CORE_SYSTEM_MAPS)
      for (const t of m.triggers)
        expect(
          m.edges.some((e) => e.from === t.id),
          `${m.id}/${t.id}`,
        ).toBe(true);
    expect(Object.fromEntries(CORE_SYSTEM_MAPS.map((m) => [m.id, m.triggers.length]))).toEqual({
      memory: 4,
      "kb-curator": 2,
      "turn-assembly": 1,
      "sub-agents": 1,
      "work-items": 3,
      crawl: 1,
      voice: 1,
    });
  });
  it("resolves every cited prompt id in its source catalog (wolf catalog, or the hub's prompt ids)", () => {
    const hub = new Set<string>(HUB_PROMPT_IDS ?? []);
    const calls = CORE_SYSTEM_MAPS.flatMap((m) => m.modelCalls);
    const cited = calls
      .filter((c) => c.promptSource !== "hub")
      .flatMap((c) => c.promptIds)
      .concat(
        CORE_SYSTEM_MAPS.flatMap((m) => m.actors.flatMap((a) => a.choices?.flatMap((c) => c.promptIds ?? []) ?? [])),
        nodes.map((x) => x.n.id).filter((id) => /^(request|delivery|pipeline|agent)\./.test(id)),
      );
    expect(cited.filter((id) => !known.has(id))).toEqual([]);
    expect(
      calls
        .filter((c) => c.promptSource === "hub")
        .flatMap((c) => c.promptIds)
        .filter((id) => !hub.has(id)),
    ).toEqual([]);
  });
  it("names only real engine steps with their fixed tier", () => {
    for (const m of CORE_SYSTEM_MAPS)
      for (const c of m.modelCalls) {
        expect(ENGINE_STEPS as readonly string[], `${m.id}/${c.id}`).toContain(c.step);
        expect(c.tier, `${m.id}/${c.id}`).toBe(STEP_TIERS[c.step as keyof typeof STEP_TIERS]);
      }
  });
  it("serves them at /v1/wolves/:name/system-maps", async () => {
    const wolfHome = mkdtempSync(join(tmpdir(), "wolfd-maps-"));
    const s = new WolfServer({ name: "w", wolfHome, conversation: new ScriptedEngine({ delayMs: 1, id: "900" }) });
    try {
      await s.attach();
      const res = await fetch(`${await s.listen()}/v1/wolves/w/system-maps`);
      expect(res.status).toBe(200);
      expect((await res.json()).maps.map((m: { id: string }) => m.id)).toContain("kb-curator");
    } finally {
      await s.close();
      rmSync(wolfHome, { recursive: true, force: true });
    }
  });
});
