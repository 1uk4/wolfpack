/** A due loop on a real hub: the scheduler dispatches loop.run to the assignee's machine (a fake workerd), and the wolf's result lands on the item (work-wolfpack-lTlf2Is). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import WebSocket from "ws";
import { createWork } from "@wolfpack/kb-store/client";
import { LINK_PROTOCOL_VERSION, parseLinkFrame, type LinkFrame } from "@wolfpack/protocol";
import { createHubServer, type HubServer } from "../../server.js";
import { hubRoots } from "../../ports/layout.js";
import { FIXTURE_DOMAIN } from "../../testing/fixture.js";
import { wolfCast } from "../../testing/tokens.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
const sockets: WebSocket[] = [];
afterEach(async () => {
  for (const w of sockets.splice(0)) w.terminate();
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function eventually<T>(cond: () => T | Promise<T>, what: string): Promise<NonNullable<T>> {
  const end = Date.now() + 8000;
  for (;;) {
    const v = await cond();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(25);
  }
}

it("fires a due loop at the assignee's machine once, and records the wolf's result on the item", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hubd-loops-"));
  tmp.push(dir);
  const hub = await createHubServer({ dataDir: dir, loopTickMs: 50 });
  servers.push(hub);
  const roots = hubRoots(dir);
  const cast = await wolfCast(hub, ["alpha", "ranger"], FIXTURE_DOMAIN);
  const json = { "Content-Type": "application/json" };
  const id = createWork(roots, { kind: "task", domain: FIXTURE_DOMAIN, title: "digest", assignee: "alpha", successCriteria: "digest posted" } as never)
    .id as string;
  const patch = (body: unknown) => fetch(`${hub.url}/v1/work/${id}`, { method: "PATCH", headers: { ...json, ...cast.operator }, body: JSON.stringify(body) });
  const read = async () => ((await (await fetch(`${hub.url}/v1/work/${id}`, { headers: cast.operator })).json()) as any).item;

  // The fake workerd of alpha's host answers loop.run with a started thread.
  const ws = new WebSocket(hub.url.replace("http", "ws") + "/v1/link", { headers: { Authorization: cast.wolves.alpha!.Authorization! } });
  sockets.push(ws);
  const cmds: Extract<LinkFrame, { t: "cmd" }>[] = [];
  ws.on("message", (d) => {
    const p = parseLinkFrame(d.toString());
    if (p.ok && p.frame.t === "cmd") {
      cmds.push(p.frame);
      ws.send(JSON.stringify({ t: "cmd.result", id: p.frame.id, ok: true, data: { status: "started", threadId: "t-loop-1" } }));
    }
  });
  await new Promise<void>((res, rej) => (ws.once("open", () => res()), ws.once("error", rej)));
  ws.send(
    JSON.stringify({
      t: "hello",
      v: LINK_PROTOCOL_VERSION,
      hostId: "h-alpha",
      laptop: false,
      wolves: [{ name: "alpha", domains: [FIXTURE_DOMAIN] }],
      kbRevisions: {},
      commands: ["loop.run"],
    }),
  );
  await sleep(100);

  expect((await patch({ body: "## Prompt\n\nPost the digest." })).status).toBe(200);
  const due = new Date(Date.now() - 5000).toISOString();
  expect((await patch({ schedule: { at: due, minutes: 20 } })).status).toBe(200);
  expect((await patch({ loop: { repeat: "0 7 * * *", whenBusy: "wait", ifOffline: "skip", enabled: true, lastRun: null } })).status).toBe(200);

  await eventually(() => cmds.length >= 1, "loop.run dispatched");
  await sleep(300); // several more ticks: the occurrence must not fire again
  expect(cmds).toHaveLength(1);
  const sent = cmds[0]!;
  expect(sent.kind).toBe("loop.run");
  expect(sent.args).toMatchObject({ workId: id, wolf: "alpha", whenBusy: "wait" });
  const runId = (sent.args as { runId: string }).runId;
  expect(Date.parse((await read()).scheduledFor)).toBeGreaterThan(Date.now());

  const post = (who: Record<string, string>, rid: string) =>
    fetch(`${hub.url}/v1/work/${id}/loop/runs/${rid}/result`, {
      method: "POST",
      headers: { ...json, ...who },
      body: JSON.stringify({ status: "ok", summary: "digest posted" }),
    });
  expect((await post(cast.wolves.ranger!, runId)).status).toBe(403); // not the assignee
  expect((await post(cast.wolves.alpha!, "r-unknown")).status).toBe(404);
  expect((await post(cast.wolves.alpha!, runId)).status).toBe(200);
  expect((await read()).loop.lastRun).toMatchObject({ status: "ok", summary: "digest posted" });
  expect((await post(cast.wolves.alpha!, runId)).status).toBe(404); // a result lands once
});

it("lists loops with prompt, cap, next run, current run and 7-day counts, and serves a loop's runs newest first", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hubd-loops-"));
  tmp.push(dir);
  const hub = await createHubServer({ dataDir: dir, loopTickMs: 50 });
  servers.push(hub);
  const roots = hubRoots(dir);
  const cast = await wolfCast(hub, ["alpha"], FIXTURE_DOMAIN);
  const json = { "Content-Type": "application/json" };
  const mk = (title: string) =>
    createWork(roots, { kind: "task", domain: FIXTURE_DOMAIN, title, assignee: "alpha", successCriteria: "done" } as never).id as string;
  const patch = (id: string, body: unknown) =>
    fetch(`${hub.url}/v1/work/${id}`, { method: "PATCH", headers: { ...json, ...cast.operator }, body: JSON.stringify(body) });
  const get = (path: string) => fetch(`${hub.url}${path}`, { headers: cast.operator });
  const block = (enabled: boolean) => ({ repeat: "0 7 * * *", whenBusy: "wait", ifOffline: "skip", enabled, lastRun: null });
  const on = mk("digest");
  const off = mk("paused");
  const plain = mk("not a loop");
  await patch(on, { body: "## Prompt\n\nPost the digest.\n\n## Notes\n\nx" });
  const dur = await patch(on, { schedule: { at: new Date(Date.now() + 3_600_000).toISOString(), minutes: 20 } });
  expect(dur.status).toBe(200);
  const onRes = await patch(on, { loop: block(true) });
  expect(onRes.status).toBe(200);
  const offRes = await patch(off, { loop: block(false) });
  expect(offRes.status).toBe(200);

  // Run history as the engine leaves it: a running run, then finished ones (newest first).
  const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  const run = (runId: string, status: string, h: number, extra: object = {}) => ({ runId, wolf: "alpha", status, startedAt: ago(h + 0.1), ...extra });
  mkdirSync(join(dir, "loops"), { recursive: true });
  writeFileSync(
    join(dir, "loops", `${on}.runs.json`),
    JSON.stringify([
      run("r4", "running", 0),
      run("r3", "ok", 1, { endedAt: ago(1) }),
      run("r2", "failed", 2, { endedAt: ago(2) }),
      run("r1", "ok", 24 * 10, { endedAt: ago(24 * 10) }),
    ]),
  );

  const all = (await (await get(`/v1/loops?domain=${FIXTURE_DOMAIN}`)).json()) as any;
  expect(typeof all.timezone).toBe("string");
  expect(all.items.map((i: any) => i.id).sort()).toEqual([on, off].sort());
  const row = all.items.find((i: any) => i.id === on);
  expect(row).toMatchObject({ title: "digest", wolf: "alpha", prompt: "Post the digest.", capMinutes: 20, runs7d: { ok: 1, failed: 1, skipped: 0 } });
  expect(row.current).toMatchObject({ runId: "r4", status: "running" });
  expect(Number.isNaN(Date.parse(row.nextRunAt))).toBe(false);
  const idle = all.items.find((i: any) => i.id === off);
  expect(idle).toMatchObject({ nextRunAt: null, capMinutes: 60, prompt: "" });
  const enabledOnly = (await (await get(`/v1/loops?domain=${FIXTURE_DOMAIN}&enabled=1`)).json()) as any;
  expect(enabledOnly.items.map((i: any) => i.id)).toEqual([on]);
  expect(((await (await get("/v1/loops?domain=nosuchdomain")).json()) as any).items ?? []).toEqual([]);

  expect((await get(`/v1/work/${plain}/loop/runs`)).status).toBe(404);
  const runs = ((await (await get(`/v1/work/${on}/loop/runs`)).json()) as any).items;
  expect(runs.map((r: any) => r.runId)).toEqual(["r4", "r3", "r2", "r1"]);
  const two = ((await (await get(`/v1/work/${on}/loop/runs?limit=2`)).json()) as any).items;
  expect(two.map((r: any) => r.runId)).toEqual(["r4", "r3"]);
});

it("lets the owner edit the Prompt and the cap alone, refuses a wolf, and returns loop on GET /v1/work/:id", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hubd-loops-"));
  tmp.push(dir);
  const hub = await createHubServer({ dataDir: dir, loopTickMs: 50 });
  servers.push(hub);
  const roots = hubRoots(dir);
  const cast = await wolfCast(hub, ["alpha"], FIXTURE_DOMAIN);
  const json = { "Content-Type": "application/json" };
  const id = createWork(roots, { kind: "task", domain: FIXTURE_DOMAIN, title: "digest", assignee: "alpha", successCriteria: "done" } as never).id as string;
  const patch = (who: Record<string, string>, body: unknown) =>
    fetch(`${hub.url}/v1/work/${id}`, { method: "PATCH", headers: { ...json, ...who }, body: JSON.stringify(body) });
  const slot = new Date(Date.now() + 3_600_000).toISOString();
  expect((await patch(cast.operator, { body: "## Prompt\n\nold\n\n## Notes\n\nkeep" })).status).toBe(200);
  expect((await patch(cast.operator, { schedule: { at: slot, minutes: 20 } })).status).toBe(200);
  expect((await patch(cast.operator, { loop: { repeat: "0 7 * * *", whenBusy: "wait", ifOffline: "skip", enabled: true, lastRun: null } })).status).toBe(200);
  const read = async () => ((await (await fetch(`${hub.url}/v1/work/${id}`, { headers: cast.operator })).json()) as any).item;
  const before = await read();
  expect(before.loop).toMatchObject({ repeat: "0 7 * * *", enabled: true });

  // Prompt: owner only, replaces just that section, an enabled loop keeps a non-empty one.
  expect((await patch(cast.wolves.alpha!, { section: { name: "Prompt", text: "hijack" } })).status).toBe(403);
  expect((await patch(cast.operator, { section: { name: "Prompt", text: "" } })).status).toBeGreaterThanOrEqual(400);
  expect((await patch(cast.operator, { section: { name: "Prompt", text: "new prompt" } })).status).toBe(200);
  const loops = (await (await fetch(`${hub.url}/v1/loops?domain=${FIXTURE_DOMAIN}`, { headers: cast.operator })).json()) as any;
  expect(loops.items[0].prompt).toBe("new prompt");
  const body = ((await (await fetch(`${hub.url}/v1/work/${id}`, { headers: cast.operator })).json()) as any).item;
  expect(body.id).toBe(id);

  // Cap alone: durationMinutes changes, scheduledFor stays; a wolf is refused.
  expect((await patch(cast.wolves.alpha!, { schedule: { minutes: 5 } })).status).toBe(403);
  expect((await patch(cast.operator, { schedule: { minutes: 45 } })).status).toBe(200);
  const after = await read();
  expect(after.durationMinutes).toBe(45);
  expect(after.scheduledFor).toBe(before.scheduledFor);
});
