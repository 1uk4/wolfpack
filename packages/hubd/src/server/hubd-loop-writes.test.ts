/** The loop block on a work item (work-wolfpack-k1KEQFA): owner-only writes, validation, round trip through the Work API and the .md. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHubServer as createRawHubServer, type HubServer } from "../server.js";
import { OP, seedTokens, workerTokenFor } from "../testing/tokens.js";
import { packSeeder } from "../testing/pack-seed.js";
import { seedEvents } from "../services/work/work-reads.js";
import { foldWork } from "@wolfpack/kb-core/work";
import { FIXTURE_DOMAIN, seedFixture } from "../testing/fixture.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});
const WOLF = { Authorization: `Bearer ${workerTokenFor("h1")}`, "X-Wolf": "howler" };
const LOOP = { repeat: "0 7 * * *", whenBusy: "wait", ifOffline: "skip", enabled: true, lastRun: null };
const setup = async () => {
  const dir = mkdtempSync(join(tmpdir(), "hubd-loop-"));
  tmp.push(dir);
  const task = seedFixture(dir).tasks[0]!;
  seedTokens(dir, ["h1"]);
  const hub = await createRawHubServer({ dataDir: dir });
  servers.push(hub);
  const seed = packSeeder(hub.url, OP);
  await seed.workspace(FIXTURE_DOMAIN);
  await seed.machine("h1");
  await seed.wolf("howler", { host: "h1", domains: [FIXTURE_DOMAIN] });
  const patch = (body: unknown, headers: Record<string, string> = OP) =>
    fetch(hub.url + `/v1/work/${task}`, { method: "PATCH", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const message = async (r: Response) => ((await r.json()) as { error: { message: string } }).error.message;
  const read = async () =>
    (await (await fetch(hub.url + `/v1/work/${task}`, { headers: OP })).json()) as {
      item: { loop?: { repeat: string; enabled: boolean; model?: unknown }; scheduledFor?: string };
    };
  return { dir, task, patch, message, read };
};
/** Make the item loop-ready: a prompt in the body and a time cap. */
const ready = async (patch: Awaited<ReturnType<typeof setup>>["patch"]) => {
  expect((await patch({ body: "## Prompt\n\nSummarise open PRs." })).status).toBe(200);
  expect((await patch({ schedule: { at: "2026-12-25T07:00:00+00:00", minutes: 20 } })).status).toBe(200);
};

describe("loop block writes", () => {
  it("the owner sets a loop; it reads back and survives in the .md", async () => {
    const { dir, task, patch, read } = await setup();
    await ready(patch);
    expect((await patch({ loop: LOOP })).status).toBe(200);
    expect((await read()).item.loop?.repeat).toBe("0 7 * * *");
    const md = readFileSync(join(dir, "kb", "base", "domains", FIXTURE_DOMAIN, "work", `${task}.md`), "utf8");
    expect(md).toContain(`loop: '{"repeat":"0 7 * * *"`);
  });

  it("a wolf is refused any loop write, but can still edit other fields of a loop item", async () => {
    const { patch, message, read } = await setup();
    await ready(patch);
    expect((await patch({ loop: LOOP })).status).toBe(200);
    const r = await patch({ loop: { ...LOOP, enabled: false } }, WOLF);
    expect(r.status).toBe(403);
    expect(await message(r)).toBe("loop settings can only be changed by the owner from the console");
    expect((await patch({ loop: null }, WOLF)).status).toBe(403);
    expect((await patch({ ops: [{ note: "n" }, { loop: null }] }, WOLF)).status).toBe(403);
    const edit = await patch({ note: "wolf note" }, WOLF);
    expect(edit.status).toBe(200);
    expect((await read()).item.loop?.enabled).toBe(true);
  });

  it("refuses a bad cron, a missing ## Prompt, and an out-of-range summary with a clear 400", async () => {
    const { patch, message } = await setup();
    let r = await patch({ loop: { ...LOOP, enabled: false, repeat: "61 * * * *" } });
    expect(r.status).toBe(400);
    expect(await message(r)).toMatch(/Invalid loop: repeat "61 \* \* \* \*" is not a valid cron/);
    r = await patch({ loop: { ...LOOP, repeat: "* * *" } });
    expect(r.status).toBe(400);
    r = await patch({ loop: { ...LOOP, enabled: false, repeat: "0 0 7 * * *" } }); // 6 fields
    expect(r.status).toBe(400);
    expect((await patch({ loop: { ...LOOP, enabled: false } })).status).toBe(200); // disabled: no prompt needed
    expect((await patch({ loop: null })).status).toBe(200);
    r = await patch({ loop: LOOP }); // enabled, but no prompt yet
    expect(r.status).toBe(400);
    expect(await message(r)).toMatch(/needs a non-empty ## Prompt section/);
    await patch({ body: "## Prompt\n\nGo." });
    r = await patch({ loop: LOOP }); // prompt, but no time cap
    expect(await message(r)).toMatch(/needs durationMinutes/);
    r = await patch({ loop: { ...LOOP, enabled: false, lastRun: { at: "2026-12-24T07:00:00Z", status: "ok", summary: "x".repeat(141) } } });
    expect(r.status).toBe(400);
  });

  it("a wolf cannot create an item with a loop block", async () => {
    await setup();
    const hub = servers[0]!;
    const r = await fetch(hub.url + "/v1/work", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...WOLF },
      body: JSON.stringify({ kind: "task", domain: FIXTURE_DOMAIN, title: "t", assignee: "howler", loop: { ...LOOP, enabled: false } }),
    });
    expect(r.status).toBe(403);
  });

  it("a schedule edit on a loop item is owner-only, but free for a wolf on a plain item", async () => {
    const { patch, message } = await setup();
    const at = { schedule: { at: "2026-12-26T07:00:00+00:00", minutes: 10 } };
    expect((await patch(at, WOLF)).status).toBe(200); // not a loop item yet
    await ready(patch);
    expect((await patch({ loop: LOOP })).status).toBe(200);
    const r = await patch(at, WOLF);
    expect(r.status).toBe(403);
    expect(await message(r)).toBe("loop settings can only be changed by the owner from the console");
    expect((await patch({ schedule: null }, WOLF)).status).toBe(403);
    expect((await patch(at)).status).toBe(200);
  });

  it("the owner creates an item with a disabled loop", async () => {
    await setup();
    const r = await fetch(servers[0]!.url + "/v1/work", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...OP },
      body: JSON.stringify({ kind: "task", domain: FIXTURE_DOMAIN, title: "t", assignee: "howler", loop: { ...LOOP, enabled: false } }),
    });
    expect(r.status).toBe(201);
    const body = (await r.json()) as { item: { loop?: { enabled: boolean } } };
    expect(body.item.loop?.enabled).toBe(false);
  });

  it("a loop's model pick is set, kept when a write omits it, and removed by null", async () => {
    const { patch, read } = await setup();
    const off = { ...LOOP, enabled: false };
    const model = { provider: "acme", id: "small-1" };
    expect((await patch({ loop: { ...off, model } })).status).toBe(200);
    expect((await read()).item.loop?.model).toEqual(model);
    expect((await patch({ loop: { ...off, whenBusy: "parallel" } })).status).toBe(200);
    expect((await read()).item.loop?.model).toEqual(model);
    expect((await patch({ loop: { ...off, model: null } })).status).toBe(200);
    expect((await read()).item.loop).toEqual(off);
  });

  it("a wolf cannot change only the loop's model pick", async () => {
    const { patch, read } = await setup();
    const off = { ...LOOP, enabled: false };
    expect((await patch({ loop: off })).status).toBe(200);
    expect((await patch({ loop: { ...off, model: { provider: "acme", id: "small-1" } } }, WOLF)).status).toBe(403);
    expect((await read()).item.loop).toEqual(off);
  });

  it("creating a loop with a null model stores no model", async () => {
    await setup();
    const r = await fetch(servers[0]!.url + "/v1/work", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...OP },
      body: JSON.stringify({ kind: "task", domain: FIXTURE_DOMAIN, title: "t", assignee: "howler", loop: { ...LOOP, enabled: false, model: null } }),
    });
    expect(r.status).toBe(201);
    expect(((await r.json()) as { item: { loop?: unknown } }).item.loop).toEqual({ ...LOOP, enabled: false });
  });

  it("the .md seed emits the loop so a replay keeps it", () => {
    const item = {
      id: "work-acme-Ft00001",
      kind: "task",
      domain: "acme",
      title: "t",
      assignee: "owner",
      stage: "plan",
      created: "2026-12-01",
      updated: "2026-12-02",
      loop: { ...LOOP, enabled: false },
    };
    const folded = foldWork(seedEvents(item as never));
    expect(folded.get("work-acme-Ft00001" as never)?.loop?.repeat).toBe("0 7 * * *");
  });
});
