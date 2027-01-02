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
import { packSeeder } from "../../testing/pack-seed.js";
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
      ws.send(
        JSON.stringify({
          t: "cmd.result",
          id: p.frame.id,
          ok: true,
          data: { status: "started", threadId: `t-loop-${cmds.length}`, model: { provider: "acme", id: "small-1" } },
        }),
      );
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

  // Run now (owner only), a result that needs the owner, and its dismissal (work-wolfpack-kb6NIjj).
  const act = (who: Record<string, string>, path: string) => fetch(`${hub.url}/v1/work/${id}/loop/${path}`, { method: "POST", headers: { ...json, ...who } });
  expect((await act(cast.wolves.alpha!, "run")).status).toBe(403);
  const now = await act(cast.operator, "run");
  expect(now.status).toBe(200);
  const run2 = (await now.json()) as { runId: string; status: string; threadId: string };
  expect(run2).toMatchObject({ status: "running", threadId: "t-loop-2", model: { provider: "acme", id: "small-1" } });
  expect((await act(cast.operator, "run")).status).toBe(409);
  const needs = async () =>
    (
      (await (await fetch(`${hub.url}/v1/needs-you`, { headers: cast.operator })).json()) as { items: { key: string; kind: string; headline: string }[] }
    ).items.filter((i) => i.kind === "loop");
  expect(
    (
      await fetch(`${hub.url}/v1/work/${id}/loop/runs/${run2.runId}/result`, {
        method: "POST",
        headers: { ...json, ...cast.wolves.alpha! },
        body: JSON.stringify({
          status: "ok",
          summary: "needs a look",
          needsYou: "approve the digest PR",
          model: { provider: "acme", id: "large-1" },
          fallbackFrom: { provider: "acme", id: "gone-1" },
        }),
      })
    ).status,
  ).toBe(200);
  const history = (await (await fetch(`${hub.url}/v1/work/${id}/loop/runs`, { headers: cast.operator })).json()) as { items: unknown[] };
  expect(history.items[0]).toMatchObject({ runId: run2.runId, model: { provider: "acme", id: "large-1" }, fallbackFrom: { provider: "acme", id: "gone-1" } });
  expect(await needs()).toMatchObject([{ key: `loop:${id}`, headline: "digest: approve the digest PR" }]);
  const record = await (await fetch(`${hub.url}/v1/work/${id}/record`, { headers: cast.operator })).text();
  expect(record).toContain("ok · ");
  expect(record).toContain("needs a look");
  expect(await (await fetch(`${hub.url}/v1/work/${id}`, { headers: cast.operator })).text()).toContain("src:t-loop-2");
  expect(((await (await act(cast.operator, "attention/clear")).json()) as { cleared: boolean }).cleared).toBe(true);
  expect(await needs()).toEqual([]);

  expect((await act(cast.wolves.ranger!, "run")).status).toBe(403);

  // Clearing rule: a failed run leaves the entry, a clean ok run clears it; the clear route is owner only.
  const finish = async (body: unknown) => {
    const r = (await (await act(cast.operator, "run")).json()) as { runId: string };
    await fetch(`${hub.url}/v1/work/${id}/loop/runs/${r.runId}/result`, {
      method: "POST",
      headers: { ...json, ...cast.wolves.alpha! },
      body: JSON.stringify(body),
    });
  };
  await finish({ status: "ok", summary: "again", needsYou: "still stuck" });
  expect(await needs()).toHaveLength(1);
  await finish({ status: "failed", summary: "boom" });
  expect(await needs()).toHaveLength(1);
  expect((await act(cast.wolves.alpha!, "attention/clear")).status).toBe(403);
  await finish({ status: "ok", summary: "fine" });
  expect(await needs()).toEqual([]);

  // Run now on a disabled loop still starts a run.
  expect((await patch({ loop: { repeat: "0 7 * * *", whenBusy: "wait", ifOffline: "skip", enabled: false, lastRun: null } })).status).toBe(200);
  expect((await act(cast.operator, "run")).status).toBe(200);
});

/** One hub on a huge tick (the scheduler never fires behind the test), the cast, and the PATCH/GET/create helpers the read and edit tests share. */
async function loopHub(wolves: string[] = ["alpha"]) {
  const dir = mkdtempSync(join(tmpdir(), "hubd-loops-"));
  tmp.push(dir);
  const hub = await createHubServer({ dataDir: dir, loopTickMs: 3_600_000 });
  servers.push(hub);
  const roots = hubRoots(dir);
  const cast = await wolfCast(hub, wolves, FIXTURE_DOMAIN);
  const json = { "Content-Type": "application/json" };
  const mk = (title: string, domain = FIXTURE_DOMAIN) =>
    createWork(roots, { kind: "task", domain, title, assignee: "alpha", successCriteria: "done" } as never).id as string;
  const patch = (id: string, body: unknown, who: Record<string, string> = cast.operator) =>
    fetch(`${hub.url}/v1/work/${id}`, { method: "PATCH", headers: { ...json, ...who }, body: JSON.stringify(body) });
  const get = (path: string, who: Record<string, string> = cast.operator) => fetch(`${hub.url}${path}`, { headers: who });
  const item = async (id: string) => (await (await get(`/v1/work/${id}`)).json()) as any;
  const block = (enabled: boolean) => ({ repeat: "0 7 * * *", whenBusy: "wait", ifOffline: "skip", enabled, lastRun: null });
  const ok = async (r: Promise<Response>) => expect((await r).status).toBe(200);
  return { dir, hub, cast, mk, patch, get, item, block, ok };
}

it("lists loops with prompt, cap, next run, current run and 7-day counts, serves a loop's runs newest first, and hides other domains", async () => {
  const { dir, hub, cast, mk, patch, get, block, ok } = await loopHub();
  const on = mk("digest");
  const off = mk("paused");
  const plain = mk("not a loop");
  const slot = new Date(Date.now() + 3_600_000).toISOString();
  await ok(patch(on, { body: "## Prompt\n\nPost the digest.\n\n## Notes\n\nx" }));
  await ok(patch(on, { schedule: { at: slot, minutes: 20 } }));
  await ok(patch(off, { loop: block(false) }));

  // Run history as the engine leaves it, written before the loop is enabled: nothing writes behind the store.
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
  await ok(patch(on, { loop: block(true) }));

  const all = (await (await get(`/v1/loops?domain=${FIXTURE_DOMAIN}`)).json()) as any;
  expect(typeof all.timezone).toBe("string");
  expect(all.items.map((i: any) => i.id).sort()).toEqual([on, off].sort());
  const row = all.items.find((i: any) => i.id === on);
  expect(row).toMatchObject({ title: "digest", wolf: "alpha", prompt: "Post the digest.", capMinutes: 20, runs7d: { ok: 1, failed: 1, skipped: 0 } });
  expect(row.current).toMatchObject({ runId: "r4", status: "running" });
  expect(row.nextRunAt).toBe(slot); // the scheduler fires at the item's scheduledFor
  expect(all.items.find((i: any) => i.id === off)).toMatchObject({ nextRunAt: null, capMinutes: 60, prompt: "" });
  const enabledOnly = (await (await get(`/v1/loops?domain=${FIXTURE_DOMAIN}&enabled=1`)).json()) as any;
  expect(enabledOnly.items.map((i: any) => i.id)).toEqual([on]);

  expect((await get(`/v1/work/${plain}/loop/runs`)).status).toBe(404);
  const runs = ((await (await get(`/v1/work/${on}/loop/runs`)).json()) as any).items;
  expect(runs.map((r: any) => r.runId)).toEqual(["r4", "r3", "r2", "r1"]);
  const two = ((await (await get(`/v1/work/${on}/loop/runs?limit=2`)).json()) as any).items;
  expect(two.map((r: any) => r.runId)).toEqual(["r4", "r3"]);

  // A worker host that does not subscribe to a domain: GET /v1/work?domain= answers 403, GET /v1/work/:id 404; the loops routes match both.
  await packSeeder(hub.url, cast.operator).workspace("other");
  const foreign = mk("foreign digest", "other");
  await ok(patch(foreign, { body: "## Prompt\n\nx" }));
  await ok(patch(foreign, { schedule: { at: slot, minutes: 20 } }));
  await ok(patch(foreign, { loop: block(true) }));
  const wolf = cast.wolves.alpha!;
  expect((await get("/v1/work?domain=other", wolf)).status).toBe(403);
  const list = await get("/v1/loops?domain=other", wolf);
  expect(list.status).toBe(403);
  expect(((await list.json()) as any).error.code).toBe("forbidden");
  expect((await get(`/v1/work/${foreign}`, wolf)).status).toBe(404);
  expect((await get(`/v1/work/${foreign}/loop/runs`, wolf)).status).toBe(404);
  const own = (await (await get("/v1/loops", wolf)).json()) as any;
  expect(own.items.map((i: any) => i.id).sort()).toEqual([on, off].sort());
});

it("lets the owner edit the Prompt and the cap alone, refuses a wolf, and returns loop on GET /v1/work/:id", async () => {
  const { mk, patch, get, item, block, ok, cast } = await loopHub();
  const id = mk("digest");
  const slot = new Date(Date.now() + 3_600_000).toISOString();
  await ok(patch(id, { body: "## Prompt\n\nold\n\n## Notes\n\nkeep" }));
  await ok(patch(id, { schedule: { at: slot, minutes: 20 } }));
  await ok(patch(id, { loop: block(true) }));
  const before = (await item(id)).item;
  expect(before.loop).toMatchObject({ repeat: "0 7 * * *", enabled: true });

  // Prompt: owner only, replaces just that section, an enabled loop keeps a non-empty one.
  expect((await patch(id, { section: { name: "Prompt", text: "hijack" } }, cast.wolves.alpha!)).status).toBe(403);
  const empty = await patch(id, { section: { name: "Prompt", text: "" } });
  expect(empty.status).toBe(400);
  expect(((await empty.json()) as any).error.code).toBe("invalid_request");
  await ok(patch(id, { section: { name: "Prompt", text: "new prompt" } }));
  const body = (await item(id)).body as string;
  expect(body).toContain("new prompt");
  expect(body).not.toContain("old");
  expect(body).toContain("## Notes\n\nkeep");
  const loops = (await (await get(`/v1/loops?domain=${FIXTURE_DOMAIN}`)).json()) as any;
  expect(loops.items[0].prompt).toBe("new prompt");

  // A body with no ## Prompt gets one appended.
  const bare = mk("bare");
  await ok(patch(bare, { body: "## Notes\n\nonly notes" }));
  await ok(patch(bare, { section: { name: "Prompt", text: "fresh" } }));
  const bareBody = (await item(bare)).body as string;
  expect(bareBody).toContain("## Notes\n\nonly notes");
  expect(bareBody).toMatch(/## Prompt\s+fresh/);

  // Cap alone: durationMinutes changes, scheduledFor stays; a wolf is refused.
  expect((await patch(id, { schedule: { minutes: 5 } }, cast.wolves.alpha!)).status).toBe(403);
  await ok(patch(id, { schedule: { minutes: 45 } }));
  const after = (await item(id)).item;
  expect(after.durationMinutes).toBe(45);
  expect(after.scheduledFor).toBe(before.scheduledFor);

  // Cap alone on an unscheduled item sets only the cap; scheduledFor stays unset.
  const free = mk("unscheduled");
  await ok(patch(free, { schedule: { minutes: 30 } }));
  const freed = (await item(free)).item;
  expect(freed.durationMinutes).toBe(30);
  expect(freed.scheduledFor ?? null).toBeNull();
});
