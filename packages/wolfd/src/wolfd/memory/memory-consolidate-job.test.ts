/** Manual Consolidate over /v1 is a background job: 202 {jobId} at once, outcome as consolidate_finished + status.lastConsolidate. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryStatusSchema, parseMemoryEvent, PROTOCOL_VERSION, type MemoryEvent } from "@wolfpack/protocol";
import { registerMemoryActions, unregisterMemoryActions, type MemoryActions } from "../../memory/actions.js";
import { memoryEventsFor } from "../../memory/events.js";
import { ScriptedEngine } from "../testing/scripted-engine.js";
import { WolfServer } from "../server.js";

const dens: string[] = [];
const servers: WolfServer[] = [];
const registered: Array<[string, MemoryActions]> = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const [d, a] of registered.splice(0)) unregisterMemoryActions(d, a);
  for (const d of dens.splice(0)) rmSync(d, { recursive: true, force: true });
});

const H = { "X-Protocol-Version": String(PROTOCOL_VERSION) };
const RESULT = { observationsProcessed: 3, topicsCreated: 1, topicsMerged: 2, topicsSkipped: 0, claimsSubmitted: 0, topicIds: ["t1"] };

async function boot(consolidate: () => Promise<unknown>, extra: Record<string, unknown> = {}) {
  const den = mkdtempSync(join(tmpdir(), "wolfd-consolidate-"));
  dens.push(den);
  const actions = { promoteEnabled: false, isBusy: () => false, consolidate, promote: () => ({}) as never, ...extra } as unknown as MemoryActions;
  registerMemoryActions(den, actions);
  registered.push([den, actions]);
  const s = new WolfServer({
    name: "w",
    den,
    conversation: new ScriptedEngine({ delayMs: 1, id: "900" }),
    conversations: { create: async () => new ScriptedEngine({ delayMs: 1, id: "101" }), get: async () => undefined } as never,
  });
  servers.push(s);
  await s.attach();
  const url = await s.listen();
  const events: MemoryEvent[] = [];
  memoryEventsFor(den, "w").subscribe((e) => events.push(e));
  const post = () => fetch(`${url}/v1/wolves/w/memory/consolidate`, { method: "POST", headers: H });
  const status = async () => MemoryStatusSchema.parse(await (await fetch(`${url}/v1/wolves/w/memory`, { headers: H })).json());
  return { post, status, events };
}

describe("consolidate as a job", () => {
  it("answers 202 with a job while a slow consolidation runs, refuses a second as memory_busy, then reports the counts", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { post, status, events } = await boot(async () => {
      await gate;
      return RESULT;
    });
    const res = await post();
    expect(res.status).toBe(202);
    const { jobId } = (await res.json()) as { jobId: string };
    expect(jobId).toMatch(/^consolidate-/);
    expect((await status()).consolidating).toEqual({ jobId });

    const busy = await post();
    expect(busy.status).toBe(409);
    expect(((await busy.json()) as { error: { details: { reason: string } } }).error.details).toMatchObject({ reason: "memory_busy" });

    release();
    await expect.poll(() => events.some((e) => e.type === "consolidate_finished")).toBe(true);
    expect(events.map((e) => e.type)).toEqual(["consolidate_started", "consolidate_finished"]);
    expect(events[1]).toMatchObject({ jobId, result: RESULT });
    expect(parseMemoryEvent(events[1]).kind).toBe("event"); // a typed client stream does not reject it
    const after = await status();
    expect(after.consolidating).toBeUndefined();
    expect(after.lastConsolidate).toMatchObject({ jobId, result: "finished", counts: RESULT });
  });

  it("reports a failed consolidation as consolidate_finished with an error and lastConsolidate failed", async () => {
    const { post, status, events } = await boot(async () => {
      throw new Error("model down");
    });
    const { jobId } = (await (await post()).json()) as { jobId: string };
    await expect.poll(() => events.some((e) => e.type === "consolidate_finished")).toBe(true);
    expect(events[1]).toMatchObject({ jobId, error: "consolidation failed" });
    expect((await status()).lastConsolidate).toMatchObject({ jobId, result: "failed", message: "consolidation failed" });
  });

  it("a synchronous throw from consolidate still ends as a failed job and frees the slot", async () => {
    const { post, status, events } = await boot(() => {
      throw new Error("sync boom");
    });
    const { jobId } = (await (await post()).json()) as { jobId: string };
    await expect.poll(() => events.some((e) => e.type === "consolidate_finished")).toBe(true);
    expect(events[1]).toMatchObject({ jobId, error: "consolidation failed" });
    const after = await status();
    expect(after.consolidating).toBeUndefined();
    expect(after.lastConsolidate).toMatchObject({ jobId, result: "failed" });
  });

  it("shows an automatic consolidation as consolidating and answers a manual press memory_busy", async () => {
    let calls = 0;
    const { post, status } = await boot(
      async () => {
        calls++;
        return RESULT;
      },
      { isConsolidating: () => true },
    );
    expect((await status()).consolidating).toEqual({ jobId: "auto" });
    const busy = await post();
    expect(busy.status).toBe(409);
    expect(((await busy.json()) as { error: { details: { reason: string } } }).error.details).toMatchObject({ reason: "memory_busy" });
    expect(calls).toBe(0);
  });
});
