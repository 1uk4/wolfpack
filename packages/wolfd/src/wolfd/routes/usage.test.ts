import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { appendUsageEvent, readLedger } from "@wolfpack/usage";
import { afterEach, expect, it, vi } from "vitest";
import { ScriptedEngine } from "../testing/scripted-engine.js";
import { createFocusStore } from "../adapters/focus-store.js";
import { fauxAssistantMessage, fauxToolCall } from "../testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "../testing/test-wolf.js";
import { WolfServer } from "../server.js";

const temps: string[] = [];
const servers: WolfServer[] = [];
let tw: TestWolf | undefined;
afterEach(async () => {
  await tw?.stop();
  tw = undefined;
  for (const s of servers.splice(0)) await s.close();
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const chatRows = (w: TestWolf) => readLedger(join(w.wolf.config.den, "usage-ledger")).filter((e) => e.source === "durable");

it("a usage request during a turn leaves its chat rows for the turn-end copy, which gives them the item bound then", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let held = false;
  const hold = defineTool({
    name: "hold",
    description: "d",
    parameters: { type: "object" as const, properties: {}, required: [] },
    async execute() {
      held = true;
      await gate;
      return { output: [{ type: "text" as const, text: "ok" }] };
    },
  });
  tw = await startTestWolf({
    script: [
      () => fauxAssistantMessage("one"),
      () => fauxAssistantMessage(fauxToolCall("hold", {}), { stopReason: "toolUse" }),
      () => fauxAssistantMessage("two"),
    ],
    hooks: { extensions: [defineExtension({ name: "test-hold", tools: [hold] })] },
    usageIngestDebounceMs: 10,
  });
  const bind = (itemId: string) => createFocusStore(tw!.wolf.config.den).set(tw!.home, { workspace: "demo", itemId, since: new Date().toISOString() });
  bind("work-wolfpack-AAAAAAA");
  await tw.submit("a");
  await vi.waitFor(() => expect(chatRows(tw!)).toHaveLength(1));
  bind("work-wolfpack-BBBBBBB");
  const turn = tw.submit("b");
  await vi.waitFor(() => expect(held).toBe(true));
  expect((await fetch(`${tw.url}/v1/wolves/testwolf/usage?machine=alpha`)).status).toBe(200);
  const midTurn = chatRows(tw).length;
  release();
  await turn;
  expect(midTurn).toBe(1);
  await vi.waitFor(() => expect(chatRows(tw!)).toHaveLength(3));
  expect(chatRows(tw).map((e) => e.item)).toEqual(["work-wolfpack-AAAAAAA", "work-wolfpack-BBBBBBB", "work-wolfpack-BBBBBBB"]);
});

it("a wolf answers with only its own usage totals by day, counting what it stamped itself as the asking machine's", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wolfd-usage-"));
  temps.push(dir);
  const ev = (o: object) =>
    JSON.stringify({
      ts: "2026-12-01T10:00:00Z",
      wolf: "w",
      source: "engine",
      use: "main",
      provider: "anthropic",
      billing: "api",
      model: "m1",
      input: 100,
      output: 50,
      cacheRead: 0,
      cacheWrite: 0,
      costUsd: 0.5,
      costSource: "reported",
      ...o,
    });
  writeFileSync(
    join(dir, "2026-12.jsonl"),
    [ev({ id: "1", machine: "box-hostname" }), ev({ id: "2" }), ev({ id: "3", wolf: "other" }), ev({ id: "4", machine: "elsewhere" }), "{torn"].join("\n") +
      "\n",
  );
  const s = new WolfServer({
    name: "w",
    env: { WOLFPACK_MACHINE_ID: "box-hostname" },
    usageLedger: { dir },
    conversation: new ScriptedEngine({ delayMs: 1, id: "900" }),
  });
  servers.push(s);
  await s.attach();
  const res = await fetch(`${await s.listen()}/v1/wolves/w/usage?machine=alpha`);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    machine: "alpha",
    days: [
      {
        day: "2026-12-01",
        rows: [
          {
            wolf: "w",
            step: "chat",
            model: "m1",
            calls: 2,
            input: 200,
            output: 100,
            cacheRead: 0,
            cacheWrite: 0,
            apiUsd: 1,
            notionalUsd: 0,
            otherUsd: 0,
            unpriced: 0,
          },
        ],
      },
    ],
  });
});

it("a memory step logged after the last turn's copy is in the next answer, with no new turn", async () => {
  tw = await startTestWolf({ script: [fauxAssistantMessage("one")], usageIngestDebounceMs: 10 });
  await tw.submit("a");
  const usage = async () => (await fetch(`${tw!.url}/v1/wolves/testwolf/usage?machine=alpha`)).json();
  await vi.waitFor(() => expect(chatRows(tw!)).toHaveLength(1));
  appendUsageEvent(tw.wolf.config.den, {
    ts: new Date().toISOString(),
    wolf: "testwolf",
    source: "engine",
    use: "step:consolidate",
    step: "consolidate",
    provider: "anthropic",
    billing: "api",
    model: "late-model",
    input: 7,
    output: 3,
    cacheRead: 0,
    cacheWrite: 0,
    costUsd: 0.25,
    costSource: "reported",
  });
  const answer = (await usage()) as { days: { rows: { model: string; input: number }[] }[] };
  expect(answer.days.flatMap((d) => d.rows).filter((r) => r.model === "late-model")).toMatchObject([{ step: "consolidate", calls: 1, input: 7 }]);
});

it("a usage request waits for the ingest still running, so a first read is not answered empty", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wolfd-usage-"));
  temps.push(dir);
  let finish!: () => void;
  const running = new Promise<void>((r) => (finish = r));
  const s = new WolfServer({
    name: "w",
    usageLedger: { dir, refresh: async () => {}, settled: () => running },
    conversation: new ScriptedEngine({ delayMs: 1, id: "901" }),
  });
  servers.push(s);
  await s.attach();
  const answer = fetch(`${await s.listen()}/v1/wolves/w/usage?machine=alpha`);
  await new Promise((r) => setTimeout(r, 100));
  appendFileSync(
    join(dir, "2026-12.jsonl"),
    JSON.stringify({
      id: "1",
      ts: "2026-12-01T10:00:00Z",
      wolf: "w",
      source: "engine",
      use: "main",
      provider: "anthropic",
      billing: "api",
      model: "m1",
      input: 100,
      output: 50,
      cacheRead: 0,
      cacheWrite: 0,
      costUsd: 0.5,
      costSource: "reported",
    }) + "\n",
  );
  finish();
  expect(((await (await answer).json()) as { days: { day: string }[] }).days.map((d) => d.day)).toEqual(["2026-12-01"]);
});
