/** GET /v1/wolves/:name/memory/plan over wolfd: the preview of the next consolidation (F9a-5, ADR 0022). */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveModelTable, type Engine } from "@wolfpack/engine";
import { writePromptOverride } from "@wolfpack/agents";
import { writeConsolidateState, writeTopic } from "@wolfpack/memory";
import { MemoryPlanSchema, MemorySettingsViewSchema, PROTOCOL_VERSION } from "@wolfpack/protocol";
import { registerMemoryActions, unregisterMemoryActions, type MemoryActions } from "../../memory/actions.js";
import { consolidatePool, durableSessionTopics, MEMORY_PROMPT_IDS } from "@wolfpack/memory/consolidation";
import { ScriptedEngine } from "../testing/scripted-engine.js";
import { WolfServer } from "../server.js";
import { buildMemoryPlan } from "./memory-plan.js";

const homes: string[] = [];
const servers: WolfServer[] = [];
const registered: Array<[string, MemoryActions]> = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const [d, a] of registered.splice(0)) unregisterMemoryActions(d, a);
  for (const d of homes.splice(0)) rmSync(d, { recursive: true, force: true });
});
const H = { "X-Protocol-Version": String(PROTOCOL_VERSION) };

async function boot(
  opts: {
    consolidating?: boolean;
    yaml?: string;
    nextTimerAt?: number;
    running?: { threshold: number; poolTarget: number; trigger: "threshold" | "timer" | "hybrid" | "manual" };
  } = {},
) {
  const home = mkdtempSync(join(tmpdir(), "wolfd-plan-"));
  homes.push(home);
  const den = join(home, "den");
  const root = join(den, ".memory", "sessions", "durable");
  mkdirSync(root, { recursive: true });
  const configFile = join(home, "wolf.yaml");
  writeFileSync(configFile, opts.yaml ?? "name: w\n");
  const actions = {
    promoteEnabled: false,
    isBusy: () => false,
    consolidating: () => opts.consolidating === true,
    ...(opts.nextTimerAt === undefined ? {} : { nextTimerAt: () => opts.nextTimerAt! }),
    consolidate: async () => ({}) as never,
    promote: () => ({}) as never,
  } as MemoryActions;
  registerMemoryActions(den, actions);
  registered.push([den, actions]);
  const modelTable = resolveModelTable({
    pack: { main: { model: "claude-sonnet-4-5" }, smart: { model: "claude-sonnet-4-5" }, fast: { model: "claude-haiku-4-5" }, transport: { local: "api" } },
    location: "local",
  });
  const s = new WolfServer({
    name: "w",
    den,
    wolfHome: home,
    configFile,
    modelTable,
    ...(opts.running ? { memoryConfig: { sandbox: false, consolidation: opts.running } } : {}),
    conversation: new ScriptedEngine({ delayMs: 1, id: "1" }),
    conversations: { create: async () => new ScriptedEngine({ delayMs: 1, id: "2" }), get: async () => undefined } as never,
  });
  servers.push(s);
  await s.attach();
  const url = await s.listen();
  return {
    home,
    den,
    root,
    url,
    plan: async (q = "") => MemoryPlanSchema.parse(await (await fetch(`${url}/v1/wolves/w/memory/plan${q}`, { headers: H })).json()),
  };
}

function pool(den: string, n: number): void {
  const dir = join(den, ".memory", "pool");
  mkdirSync(dir, { recursive: true });
  const lines = Array.from({ length: n }, (_, i) => JSON.stringify({ timestamp: `2026-10-20T10:0${i}:00Z`, content: `observation ${i} `.repeat(60) }));
  writeFileSync(join(dir, "observations.jsonl"), lines.join("\n") + "\n");
}
const put = (root: string, id: string, body: string) =>
  writeTopic(root, { id, title: id.toUpperCase(), summary: `About ${id}`, updated: "2026-10-01 10:00", body });
const treeOf = (dir: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true }))
    if (e.isFile()) out[join(e.parentPath, e.name)] = readFileSync(join(e.parentPath, e.name), "utf8");
  return out;
};
/** Runs a real consolidation with an engine that records the system and user prompt it was sent. */
async function realCall(den: string, poolTarget?: number): Promise<{ sent: number; calls: number }> {
  let sent = 0;
  let calls = 0;
  const engine = {
    call: async (_s: string, schema: { parse: (v: unknown) => unknown }, o: { system: string; prompt: string }) => {
      calls++;
      sent += Math.ceil(o.system.length / 4) + Math.ceil(o.prompt.length / 4);
      return schema.parse({ actions: [] });
    },
  } as unknown as Engine;
  await consolidatePool({
    wolfDen: den,
    wolfName: "w",
    engine,
    skipClaims: true,
    workLog: "fold",
    sessionTopics: durableSessionTopics(den),
    ...(poolTarget !== undefined ? { poolTarget } : {}),
  });
  return { sent, calls };
}

describe("memory plan route", () => {
  it("reports the size of the prompt a real consolidation sends, with an edited topic in full and the rest as index lines", async () => {
    const { den, root, plan } = await boot();
    put(root, "alpha", "alpha body ".repeat(40));
    put(root, "beta", "beta body ".repeat(40));
    put(root, "gamma", "gamma body ".repeat(40));
    pool(den, 6);
    await realCall(den); // first run: marker written
    put(root, "beta", "beta body EDITED ".repeat(40));
    pool(den, 5);

    const p = await plan();
    expect(p.consolidate.input.marker).toBe("snapshot");
    expect(p.consolidate.topics.items.map((t) => [t.id, t.mode])).toEqual([
      ["alpha", "index"],
      ["beta", "full"],
      ["gamma", "index"],
    ]);
    expect(p.consolidate.input.fullTokens).toBeGreaterThan(p.consolidate.input.indexTokens);
    expect(p.consolidate.cost.state).toBe("ok");
    expect(p.consolidate.cost.usd).toBeGreaterThan(0);
    expect(p.extract).toBeNull();
    expect(p.consolidate.attemptsMax).toBe(2); // the index-only merge rerun can make a second call

    const { sent } = await realCall(den);
    expect(sent).toBe(2024);
    expect(p.consolidate.input.tokens).toBe(2024);
  });

  it("after a recorded blind drop the plan sends the blindly aimed topic in full, and its size equals the live retry's", async () => {
    const { den, root, plan } = await boot();
    put(root, "alpha", "alpha body ".repeat(40));
    put(root, "beta", "beta body ".repeat(40));
    pool(den, 6);
    await realCall(den); // marker written: both topics are index-only on the next run
    pool(den, 6);
    // First call aims at index-only alpha; the rerun (alpha now in full) aims at index-only beta: blind, so the batch is kept.
    const aims = ["alpha", "beta"];
    const aimAtAlpha = {
      call: async (_s: string, schema: { parse: (v: unknown) => unknown }) => {
        const id = aims.shift() ?? "beta";
        return schema.parse({
          actions: [{ sessionTopicId: id, action: "merge", reasoning: "r", result: { id, title: id.toUpperCase(), summary: "s", body: "blind" } }],
        });
      },
    } as unknown as Engine;
    await consolidatePool({ wolfDen: den, wolfName: "w", engine: aimAtAlpha, skipClaims: true, workLog: "fold", sessionTopics: durableSessionTopics(den) });

    const p = await plan();
    expect(p.consolidate.topics.items.map((t) => [t.id, t.mode])).toEqual([
      ["alpha", "index"],
      ["beta", "full"],
    ]); // beta was the blind write
    const { sent } = await realCall(den);
    expect(p.consolidate.input.tokens).toBe(sent);
  });

  it("builds the domain context from the workspaces: list, with KB_BASE descriptions only when KB_OPS is set too, as the extension's kbRoots does", async () => {
    const { den } = await boot();
    pool(den, 3);
    const kb = join(den, "..", "kb");
    mkdirSync(join(kb, "domains", "alpha"), { recursive: true });
    writeFileSync(join(kb, "domains", "alpha", "meta.yaml"), "label: Alpha\ndescription: a long distinctive description of the alpha domain\n");
    const doc = { workspaces: ["alpha", "beta"] };
    const tokens = async (env: NodeJS.ProcessEnv, d: Record<string, unknown> = doc) =>
      (await buildMemoryPlan({ wolf: "w", den, doc: d, env, query: {} })).consolidate.input.tokens;
    const none = await tokens({});
    // A wolf on several workspaces sends the domain list; one on a single workspace sends none.
    expect(none).toBeGreaterThan(await tokens({}, { workspaces: ["alpha"] }));
    expect(await tokens({ KB_BASE: kb })).toBe(none); // no KB_OPS: live passes no kbBase, so no descriptions
    expect(await tokens({ KB_BASE: kb, KB_OPS: join(kb, "ops") })).toBeGreaterThan(none);
  });

  it("prices the plan with the pack's usage.prices override from WOLFPACK_USAGE_PRICES, and with the engine prices when none is set", async () => {
    const { den } = await boot();
    pool(den, 3);
    const modelTable = resolveModelTable({
      pack: { main: { model: "claude-sonnet-4-5" }, smart: { model: "claude-sonnet-4-5" }, fast: { model: "claude-haiku-4-5" }, transport: { local: "api" } },
      location: "local",
    });
    const cost = async (env: NodeJS.ProcessEnv) => (await buildMemoryPlan({ wolf: "w", den, doc: {}, env, modelTable, query: {} })).consolidate;
    const base = await cost({});
    const prices = { version: "mine", models: { "anthropic/claude-sonnet-4-5": { input: 1000, output: 0, cacheRead: 0, cacheWrite: 0 } } };
    const over = await cost({ WOLFPACK_USAGE_PRICES: JSON.stringify(prices) });
    expect(over.input.tokens).toBe(base.input.tokens);
    expect(over.cost.usd).toBeCloseTo(base.input.tokens / 1000, 6); // 1000 USD per million input tokens
    expect(base.cost.usd).not.toBeCloseTo(over.cost.usd!, 3);
    expect((await cost({ WOLFPACK_USAGE_PRICES: "{nope" })).cost.usd).toBe(base.cost.usd); // unreadable: engine fallback
  });

  it("sizes the run with the config the daemon is running, not a wolf.yaml edit that waits for a restart", async () => {
    const { den, plan } = await boot({
      yaml: "name: w\nmemory:\n  consolidation:\n    threshold: 999999\n    trigger: manual\n",
      running: { threshold: 500, poolTarget: 400, trigger: "threshold" },
    });
    pool(den, 6);
    const p = await plan();
    expect(p.consolidate.trigger.threshold).toBe(500);
    expect(p.consolidate.trigger.mode).toBe("threshold");
    expect(p.consolidate.trigger.state).toBe("due");
  });

  it("reads the marker of the scope the live call uses: a den-scope marker does not make a session run a snapshot", async () => {
    const { den, root, plan } = await boot();
    put(root, "alpha", "alpha body ".repeat(40));
    pool(den, 3);
    await writeConsolidateState(den, [], "den"); // the legacy path's marker, not the session's
    expect((await plan()).consolidate.input.marker).toBe("none");
    await writeConsolidateState(den, [], `session:${durableSessionTopics(den).sessionId}`);
    expect((await plan()).consolidate.input.marker).toBe("snapshot");
  });

  it("sizes a threshold run with tagged observations in the pool like the real call: only the overflow above the pool target, never the tagged ones", async () => {
    const { den, plan } = await boot({ yaml: "name: w\nmemory:\n  consolidation:\n    threshold: 500\n    poolTarget: 400\n" });
    const dir = join(den, ".memory", "pool");
    mkdirSync(dir, { recursive: true });
    const lines = Array.from({ length: 14 }, (_, i) =>
      JSON.stringify({
        timestamp: `2026-10-20T10:${String(i).padStart(2, "0")}:00Z`,
        content: `observation ${i} `.repeat(60),
        ...(i % 4 === 0 ? { work: "work-w-abc1234" } : {}),
      }),
    );
    writeFileSync(join(dir, "observations.jsonl"), lines.join("\n") + "\n");
    const p = await plan();
    expect(p.consolidate.trigger.state).toBe("due");
    const { sent, calls } = await realCall(den, 400);
    expect(calls).toBe(1);
    expect(sent).toBe(2658);
    expect(p.consolidate.input.tokens).toBe(2658);
  });

  it("changes nothing: the den is byte-identical after a plan", async () => {
    const { home, den, root, plan } = await boot();
    put(root, "alpha", "alpha body");
    pool(den, 6);
    const before = treeOf(home);
    await plan();
    await plan("?limit=1");
    expect(treeOf(home)).toEqual(before);
  });

  it("pages the topic list with limit and cursor, the same scalars on every page", async () => {
    const { den, root, plan } = await boot();
    for (const id of ["a", "b", "c"]) put(root, id, `${id} body`);
    pool(den, 6);
    const seen: string[] = [];
    const scalars: string[] = [];
    let cursor: string | null = null;
    do {
      const p = await plan(`?limit=1${cursor ? `&cursor=${cursor}` : ""}`);
      expect(p.consolidate.topics.items).toHaveLength(1);
      seen.push(p.consolidate.topics.items[0]!.id);
      const { topics: _t, ...rest } = p.consolidate;
      scalars.push(JSON.stringify(rest));
      cursor = p.consolidate.topics.next;
    } while (cursor);
    expect(seen).toEqual(["a", "b", "c"]);
    expect(new Set(scalars).size).toBe(1);
  });

  it("counts an edited prompt template in the plan's size", async () => {
    const { home, den, plan } = await boot();
    pool(den, 6);
    const before = (await plan()).consolidate.input;
    writePromptOverride(home, MEMORY_PROMPT_IDS.system, `${"A much longer system prompt. ".repeat(1000)}`);
    const after = (await plan()).consolidate.input;
    expect(after.tokens).toBeGreaterThan(before.tokens + 1000);
    expect(after.templateTokens).toBeGreaterThan(before.templateTokens + 1000);
  });

  it("states the trigger: due over the threshold, idle under it, running while a consolidation is in flight", async () => {
    const yaml = "name: w\nmemory:\n  consolidation:\n    threshold: 500\n";
    const due = await boot({ yaml });
    pool(due.den, 6); // ~1200 tokens
    expect((await due.plan()).consolidate.trigger).toMatchObject({ mode: "hybrid", state: "due", threshold: 500 });
    const idle = await boot();
    pool(idle.den, 6);
    expect((await idle.plan()).consolidate.trigger.state).toBe("idle");
    const busy = await boot({ consolidating: true });
    expect((await busy.plan()).consolidate.trigger.state).toBe("running");
  });

  it("reports the extension's next timer fire time, and calls an elapsed timer with a pool due", async () => {
    const future = Date.parse("2099-01-01T00:00:00Z");
    const waiting = await boot({ nextTimerAt: future });
    pool(waiting.den, 6);
    expect((await waiting.plan()).consolidate.trigger).toMatchObject({ state: "idle", nextTimerAt: "2099-01-01T00:00:00.000Z" });
    const elapsed = await boot({ nextTimerAt: Date.parse("2020-01-01T00:00:00Z") });
    pool(elapsed.den, 6);
    expect((await elapsed.plan()).consolidate.trigger).toMatchObject({ state: "due", nextTimerAt: "2020-01-01T00:00:00.000Z" });
    expect((await (await boot()).plan()).consolidate.trigger.nextTimerAt).toBeNull();
  });

  it("makes the consolidate setting's live size the plan's input tokens and cost, no longer pending", async () => {
    const { den, url, plan } = await boot();
    pool(den, 6);
    const view = MemorySettingsViewSchema.parse(await (await fetch(`${url}/v1/wolves/w/memory/settings`, { headers: H })).json());
    const live = view.consolidate.send.live;
    expect(live.costState).toBe("ok");
    expect(live.tokens).toBe((await plan()).consolidate.input.tokens);
  });
});
