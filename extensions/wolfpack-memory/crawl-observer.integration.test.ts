/**
 * Full-transcript observer, driven through a real sandboxed durable wolf (startTestWolf: real sqlite + pi-durable,
 * /v1 over HTTP, scripted model). The memory Engine is the stubbed `engine.call` seam; forks and task-owned
 * conversations are created through the opened Harness (engine.harness), because /v1 only drives the home thread.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Engine } from "@wolfpack/engine";
import { takeSnapshot } from "@wolfpack/engine";
import { startLocalWorkServer } from "@wolfpack/work-server";
import { HttpConsoleClient } from "@wolfpack/client";
import { startWolf } from "../../packages/harness/src/wolfd/run.js";
import { adaptToDurable } from "../../packages/harness/src/adapters/durable.js";
import { createScriptedModel, fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "../../packages/harness/src/wolfd/scripted-model.js";
import createMemoryExtension from "./unified.js";
import createCrawlExtension from "./unified-crawl.js";

const dirs: string[] = [];
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), `crawl-obs-${p}-`));
  dirs.push(d);
  return d;
};
/** Pads a marker into a sentence long enough to pass the observer's minimum text length. */
const say = (marker: string) => `${marker}: we decided to cache the session lookups for five minutes because the profile endpoint was the hot path.`;
const reply = (marker: string) => fauxAssistantMessage(say(marker));
/** Engine stub: every classify call is recorded (its prompt) and yields one distinct observation. */
function stubEngine(opts: { failClassifyCall?: number } = {}) {
  const prompts: string[] = [];
  const steps: string[] = [];
  let classifyCalls = 0;
  const engine = {
    call: async (step: string, schema: { parse: (v: unknown) => unknown }, args: { prompt: string }) => {
      steps.push(step);
      if (step === "classify") {
        if (opts.failClassifyCall === ++classifyCalls) throw new Error("boom");
        prompts.push(args.prompt);
        return schema.parse({ observations: [{ timestamp: `2026-10-25 10:${String(prompts.length).padStart(2, "0")}`, content: `Observation number ${prompts.length} about caching` }] });
      }
      if (step === "consolidate") {
        return schema.parse({
          actions: [{ sessionTopicId: "x", action: "create", reasoning: "new", result: { id: "caching", title: "Caching", summary: "Session lookups are cached", body: "Cache session lookups for five minutes." } }],
        });
      }
      if (step === "distill") {
        return schema.parse({ contributions: [{ slug: "main", title: "Caching", summary: "Session lookups are cached", body: "## Details\nCache session lookups." }] });
      }
      throw new Error(`unexpected step ${step}`);
    },
  } as unknown as Engine;
  return { engine, prompts, steps, text: () => prompts.join("\n=====\n") };
}

async function devRoot(): Promise<string> {
  const live = tmp("live");
  const work = join(live, "work");
  const srv = await startLocalWorkServer({ ledgerDir: work, token: "live-fixture" });
  await srv.close();
  mkdirSync(join(live, "ops"), { recursive: true });
  mkdirSync(join(live, "den"), { recursive: true });
  const dev = join(tmp("dev"), "snap");
  takeSnapshot({ source: { workDir: work, workBaseDir: join(work, "base"), opsDir: join(live, "ops"), denDir: join(live, "den") }, devRoot: dev });
  return dev;
}

async function waitFor(cond: () => boolean | Promise<boolean>, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error("waitFor: timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}
/** Negative case only (nothing to wait for): a short quiet period. */
const quiet = () => new Promise((r) => setTimeout(r, 300));


describe("planning survives a restart", () => {
  it("a second wolfd on the same den mid-planning keeps skipping the interview turns, then resumes after cancel", async () => {
    const dev = await devRoot();
    const root = tmp("restart");
    const src = tmp("PLANSRC");
    writeFileSync(join(src, "note.md"), "# n\n");
    mkdirSync(join(root, "work"));

    /** One wolfd generation on the shared root + sandbox den; `script` answers its model requests. */
    async function generation(script: FauxResponseStep[], engine: Engine) {
      const scripted = createScriptedModel(script);
      const tier = { model: scripted.modelId, modelSource: "default", provider: scripted.provider, piModel: `${scripted.provider}/${scripted.modelId}` };
      writeFileSync(join(root, "models.json"), JSON.stringify({ location: "local", transport: "api", transportSource: "default", tiers: { main: tier, smart: tier, fast: tier }, steps: {}, warnings: [] }));
      writeFileSync(join(root, "wolf.yaml"), `name: testwolf\nworkspace: ${join(root, "work")}\nsandbox:\n  root: ${dev}\n`);
      const wolf = await startWolf({
        configPath: join(root, "wolf.yaml"),
        env: { WOLFPACK_MODELS_FILE: join(root, "models.json") },
        home: root,
        models: scripted.models,
        extraExtensions: ({ config, den, env }) => [
          adaptToDurable(createMemoryExtension({ ...config.memory, engine }, { wolfDen: den, wolfName: "testwolf", domains: ["wolfpack"], wolfConfig: { sandbox: config.sandbox }, env }), { wolfDen: den, wolfName: "testwolf" }),
          adaptToDurable(createCrawlExtension({}, { wolfDen: den, wolfName: "testwolf", domains: ["wolfpack"], wolfConfig: {}, env, capabilities: { askCards: true } }), { wolfDen: den, wolfName: "testwolf" }),
        ],
      });
      const client = new HttpConsoleClient({ baseUrl: wolf.url });
      const submit = async (text: string) => {
        await client.submit("testwolf/home", text, { whenBusy: "reject" });
        for await (const _ of client.watch("testwolf/home")) void _;
      };
      return { wolf, submit };
    }

    const first = stubEngine();
    const g1 = await generation(
      [fauxAssistantMessage([fauxToolCall("crawl_start", { path: src, draft: true })], { stopReason: "toolUse" }), reply("PLAN_CHATTER_1")],
      first.engine,
    );
    await g1.submit(say("USER_CRAWL"));
    await g1.wolf.close(); // restart mid-planning (no cancel, no finalize)

    const second = stubEngine();
    const g2 = await generation(
      [reply("CHATTER_2"), fauxAssistantMessage([fauxToolCall("crawl_cancel", {})], { stopReason: "toolUse" }), reply("CANCELLED"), reply("A_AFTER")],
      second.engine,
    );
    try {
      await g2.submit(say("USER_RESTART"));
      await g2.submit(say("USER_CANCEL"));
      await g2.submit(say("USER_AFTER"));
      await waitFor(() => second.text().includes("A_AFTER"));
      await quiet();
      const all = first.text() + second.text();
      for (const planning of ["USER_CRAWL", "PLAN_CHATTER_1", "USER_RESTART", "CHATTER_2", "USER_CANCEL", "CANCELLED", "PLANSRC"]) expect(all).not.toContain(planning);
      expect(second.text()).toContain("USER_AFTER");
    } finally {
      await g2.wolf.close();
    }
  });
});
