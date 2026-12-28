/** A loop's picked model on the real engine (work-wolfpack-ik0WhkH): how an unknown model id surfaces, and what a run's sub-agents use. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "../testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "../testing/test-wolf.js";

const ID = "work-wolfpack-loop0001";
let tw: TestWolf | undefined;
let workApi: Server | undefined;
let slots: string | undefined;
let results: unknown[] = [];
afterEach(async () => {
  await tw?.stop();
  await new Promise<void>((r) => (workApi ? workApi.close(() => r()) : r()));
  if (slots) rmSync(slots, { recursive: true, force: true });
  tw = workApi = slots = undefined;
  results = [];
});

/** One run of a loop whose pick is scripted/`pick`. */
async function run(pick: string, script: FauxResponseStep[]) {
  workApi = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url?.endsWith("/result")) results.push(JSON.parse(raw));
      const model = { provider: "scripted", id: pick };
      const loop = { repeat: "0 2 * * *", whenBusy: "parallel", ifOffline: "skip", enabled: true, lastRun: null, model };
      const item = { id: ID, kind: "task", title: "Nightly", stage: "in_build", domain: "wolfpack", dependsOn: [], loop };
      res.end(JSON.stringify(req.method === "GET" ? { item, body: "## Prompt\n\nCheck.\n" } : { ok: true }));
    });
  });
  await new Promise<void>((r) => workApi!.listen(0, "127.0.0.1", r));
  slots = mkdtempSync(join(tmpdir(), "loop-model-slots-"));
  tw = await startTestWolf({
    script,
    extraModels: ["scripted-2"],
    env: {
      WOLFPACK_SUBAGENT_SLOTS: slots,
      WORK_ENDPOINT: `http://127.0.0.1:${(workApi.address() as AddressInfo).port}`,
      WORK_TOKEN: "tok",
    },
  });
  const res = await fetch(`${tw.url}/v1/wolves/testwolf/loops/run`, {
    method: "POST",
    body: JSON.stringify({ workId: ID, runId: "r1", whenBusy: "parallel" }),
  });
  const started = await res.json();
  for (let i = 0; i < 500 && results.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  return started;
}
const DEFAULT = { provider: "scripted", id: "scripted-1" };

describe("a loop's picked model on the real engine", () => {
  it("falls back to the default when the engine does not know the pick", async () => {
    const used: string[] = [];
    await run("removed-model", [
      (_c, _o, _s, model) => {
        used.push(model.id);
        return fauxAssistantMessage("SUMMARY: fine");
      },
    ]);
    expect(used).toEqual(["scripted-1"]);
    expect(results).toEqual([{ status: "ok", summary: "fine", model: DEFAULT, fallbackFrom: { provider: "scripted", id: "removed-model" } }]);
  }, 30_000);

  it("leaves the run's sub-agents on the wolf's usual model", async () => {
    const used: Array<[string, string]> = [];
    let childAsked = false;
    const step: FauxResponseStep = async (context, _o, _s, model) => {
      const seen = JSON.stringify(context.messages);
      if (!seen.includes("scheduled run")) {
        used.push(["child", model.id]);
        childAsked = true;
        return fauxAssistantMessage("child done");
      }
      used.push(["loop", model.id]);
      if (!seen.includes('"toolResult"'))
        return fauxAssistantMessage(fauxToolCall("subagent", { agent: "scout", task: "look", name: "kid" }), { stopReason: "toolUse" });
      for (let i = 0; i < 500 && !childAsked; i++) await new Promise((r) => setTimeout(r, 10));
      return fauxAssistantMessage("SUMMARY: fine");
    };
    await run("scripted-2", [step, step, step, step]);
    expect(used.filter(([who]) => who === "child")).toEqual([["child", "scripted-1"]]);
    expect(used.filter(([who]) => who === "loop").map(([, m]) => m)).toEqual(["scripted-2", "scripted-2"]);
  }, 30_000);
});
