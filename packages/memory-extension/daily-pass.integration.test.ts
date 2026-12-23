/**
 * Pins today's daily promote pass (work-wolfpack-5E9GeUV, F9a-2): it runs at most once per UTC day, and only at the
 * end of an auto-consolidate (threshold or timer). The manual HTTP consolidate does not run it. Later F9a tasks
 * change when consolidation runs; this file must stay green through them.
 * The clock is injected by faking Date only (timers stay real). The memory Engine is stubbed; KB roots, den and
 * active-hours are temp dirs/files.
 */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi, describe } from "vitest";
import type { Engine } from "@wolfpack/engine";
import { PROTOCOL_VERSION } from "@wolfpack/protocol";
import { adaptToDurable } from "@wolfpack/engine/providers/durable.js";
import { fauxAssistantMessage } from "../../packages/wolfd/src/wolfd/testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "../../packages/wolfd/src/wolfd/testing/test-wolf.js";
import createMemoryExtension from "./unified.js";

vi.setConfig({ testTimeout: 30_000 });

const DAY1 = "2026-11-10";
const DAY2 = "2026-11-11";
const dirs: string[] = [];
let tw: TestWolf | undefined;
let logs: string[] = [];
beforeEach(() => {
  logs = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void logs.push(a.join(" ")));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${DAY1}T12:00:00Z`));
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await tw?.stop();
  tw = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const count = (re: RegExp) => logs.filter((l) => re.test(l)).length;
const passes = () => count(/Daily promote pass:/);
const consolidations = () => count(/Auto-consolidated into session topics/);
// performance.now, not Date: Date is frozen by the injected clock.
async function until(fn: () => boolean, ms = 6000): Promise<void> {
  const end = performance.now() + ms;
  while (!fn()) {
    if (performance.now() > end) throw new Error("until: timed out");
    await sleep(20);
  }
}
async function stays(fn: () => boolean, ms = 300): Promise<void> {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    expect(fn()).toBe(true);
    await sleep(20);
  }
}

const stubEngine = (): Engine =>
  ({
    call: async (step: string, schema: { parse: (v: unknown) => unknown }) => {
      if (step === "classify")
        return schema.parse({
          observations: [{ timestamp: "2026-11-10 10:00", content: "Sessions are cached for five minutes because the profile endpoint is the hot path." }],
        });
      if (step === "consolidate")
        return schema.parse({
          actions: [
            {
              sessionTopicId: "x",
              action: "create",
              reasoning: "new",
              result: { id: "caching", title: "Caching", summary: "Session lookups are cached", body: "Cache session lookups for five minutes." },
            },
          ],
        });
      if (step === "distill") return schema.parse({ contributions: [] });
      throw new Error(`unexpected step ${step}`);
    },
  }) as unknown as Engine;

/** A wolf whose owner was active on both days, with KB roots so the daily pass is available. */
async function startWolf(consolidation: Record<string, unknown>): Promise<TestWolf> {
  const kb = mkdtempSync(join(tmpdir(), "dpass-kb-"));
  dirs.push(kb);
  writeFileSync(join(kb, "workspaces.json"), JSON.stringify({ workspaces: [{ name: "wolfpack" }] }));
  tw = await startTestWolf({
    script: Array.from({ length: 4 }, () =>
      fauxAssistantMessage("We decided to cache the session lookups for five minutes because the profile endpoint was the hot path."),
    ),
    yaml: "",
    hooks: {
      extensions: ({ den, env }) => {
        mkdirSync(join(den, "memory"), { recursive: true });
        writeFileSync(join(den, "memory", "active-hours.json"), JSON.stringify({ version: 1, hours: [`${DAY1}T00`, `${DAY2}T00`] }));
        return [
          adaptToDurable(
            createMemoryExtension({ live: true, engine: stubEngine(), consolidation, intervalMs: 50 } as never, {
              wolfDen: den,
              wolfName: "testwolf",
              domains: ["wolfpack"],
              wolfConfig: {},
              env: { ...env, KB_BASE: kb, KB_OPS: kb },
            }),
            { wolfDen: den, wolfName: "testwolf" },
          ),
        ];
      },
    },
  });
  return tw;
}
const poolFile = (t: TestWolf) => join(t.wolf.config.den, ".memory", "pool", "observations.jsonl");
/** A new pool line (what the observer adds) so the timer sees something unsaved. */
function addObservation(t: TestWolf, n: number): void {
  mkdirSync(join(t.wolf.config.den, ".memory", "pool"), { recursive: true });
  appendFileSync(
    poolFile(t),
    JSON.stringify({ timestamp: "2026-11-10T10:00:00", content: `Observation: fact number ${n}`, recordedAt: new Date().toISOString(), domain: "wolfpack" }) +
      "\n",
  );
}

describe("daily promote pass", () => {
  it("threshold: runs once per UTC day, after an auto-consolidate, and again the next day", async () => {
    const t = await startWolf({ trigger: "threshold", threshold: 1, poolTarget: 0 });
    await t.submit("first");
    await until(() => passes() === 1);
    expect(consolidations()).toBe(1);

    await t.submit("second, same day");
    await until(() => consolidations() === 2);
    await stays(() => passes() === 1);

    vi.setSystemTime(new Date(`${DAY2}T01:00:00Z`));
    await t.submit("third, next day");
    await until(() => consolidations() === 3);
    await until(() => passes() === 2);
  });

  it("timer: runs once per UTC day, after an auto-consolidate, and again the next day", async () => {
    const t = await startWolf({ trigger: "timer", poolTarget: 0 });
    addObservation(t, 1);
    await until(() => passes() === 1);
    expect(consolidations()).toBe(1);

    addObservation(t, 2);
    await until(() => consolidations() === 2);
    await stays(() => passes() === 1);

    vi.setSystemTime(new Date(`${DAY2}T01:00:00Z`));
    addObservation(t, 3);
    await until(() => consolidations() === 3);
    await until(() => passes() === 2);
  });

  it("no consolidate, no pass; the manual HTTP consolidate does not run it either", async () => {
    const t = await startWolf({ trigger: "manual", poolTarget: 0 });
    await t.submit("hello");
    await until(() => existsSync(poolFile(t)));
    await stays(() => consolidations() === 0 && passes() === 0);

    const res = await fetch(`${t.url}/v1/wolves/testwolf/memory/consolidate`, { method: "POST", headers: { "X-Protocol-Version": String(PROTOCOL_VERSION) } });
    expect(res.status).toBeLessThan(300);
    // The route's consolidate is not the auto path, so it logs no "Auto-consolidated" line. Wait for it to be done
    // (the topic file exists) and past it, then no pass may have followed it.
    await until(() => existsSync(join(t.wolf.config.den, ".memory", "sessions", "durable", "caching.md")));
    await stays(() => passes() === 0, 500);
  });
});
