/** A due loop on a real hub: the scheduler dispatches loop.run to the assignee's machine (a fake workerd), and the wolf's result lands on the item (work-wolfpack-lTlf2Is). */
import { mkdtempSync, rmSync } from "node:fs";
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
      ws.send(JSON.stringify({ t: "cmd.result", id: p.frame.id, ok: true, data: { status: "started", threadId: `t-loop-${cmds.length}` } }));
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
  expect(run2).toMatchObject({ status: "running", threadId: "t-loop-2" });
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
        body: JSON.stringify({ status: "ok", summary: "needs a look", needsYou: "approve the digest PR" }),
      })
    ).status,
  ).toBe(200);
  expect(await needs()).toMatchObject([{ key: `loop:${id}`, headline: "digest: approve the digest PR" }]);
  const record = await (await fetch(`${hub.url}/v1/work/${id}/record`, { headers: cast.operator })).text();
  expect(record).toContain("ok · ");
  expect(record).toContain("needs a look");
  expect(record).toContain("src:t-loop-2");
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
