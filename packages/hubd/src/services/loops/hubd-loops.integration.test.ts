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
