import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { ScriptedEngine } from "../testing/scripted-engine.js";
import { WolfServer } from "../server.js";

const temps: string[] = [];
const servers: WolfServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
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
