/** F7-8: POST/GET /v1/work/:id/observations (capped hub store, tagged only) and the observations.flush link command. A fake machine plays workerd. */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { LINK_PROTOCOL_VERSION, parseLinkFrame, type LinkFrame } from "@wolfpack/protocol";
import { createWork } from "@wolfpack/kb-store/client";
import { createHubServer, type HubServer } from "../../server.js";
import { hubRoots } from "../../ports/layout.js";
import { FIXTURE_DOMAIN, seedFixture } from "../../testing/fixture.js";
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
async function eventually(cond: () => unknown, what: string) {
  const end = Date.now() + 4000;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(15);
  }
}

async function setup(opts: { cap?: number; maxItems?: number; commandTimeoutMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hubd-obs-"));
  tmp.push(dir);
  seedFixture(dir);
  const roots = hubRoots(dir);
  const id = createWork(roots, { kind: "task", domain: FIXTURE_DOMAIN, title: "task x", assignee: "alpha", successCriteria: "ok" } as never).id as string;
  const hub = await createHubServer({
    dataDir: dir,
    authPollMs: 30,
    ...(opts.cap ? { workObservationsCap: opts.cap } : {}),
    ...(opts.maxItems ? { workObservationsMaxItems: opts.maxItems } : {}),
    ...(opts.commandTimeoutMs ? { commandTimeoutMs: opts.commandTimeoutMs } : {}),
  });
  servers.push(hub);
  const cast = await wolfCast(hub, ["alpha", "ranger"], FIXTURE_DOMAIN);
  const json = { "Content-Type": "application/json" };
  const post = (who: Record<string, string>, body: unknown, path = "") =>
    fetch(`${hub.url}/v1/work/${id}/observations${path}`, { method: "POST", headers: { ...json, ...who }, body: JSON.stringify(body) });
  const get = () => fetch(`${hub.url}/v1/work/${id}/observations`, { headers: cast.operator });
  /** A fake workerd on alpha's host (h-alpha): connects with alpha's worker token and collects the frames it receives. */
  async function machine() {
    const ws = new WebSocket(hub.url.replace("http", "ws") + "/v1/link", { headers: { Authorization: cast.wolves.alpha!.Authorization! } });
    sockets.push(ws);
    const frames: LinkFrame[] = [];
    ws.on("message", (d) => {
      const p = parseLinkFrame(d.toString());
      if (p.ok) frames.push(p.frame);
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
        commands: ["observations.flush"],
      }),
    );
    await eventually(() => frames.some((f) => f.t === "welcome"), "welcome");
    return { ws, cmds: () => frames.filter((f) => f.t === "cmd") as Extract<LinkFrame, { t: "cmd" }>[] };
  }
  return { hub, id, dir, roots, cast, post, get, machine };
}
const obs = (n: number, work: string | undefined) => Array.from({ length: n }, (_, i) => ({ id: `o${i}`, content: `seen ${i}`, ...(work ? { work } : {}) }));

describe("work observations on the hub", () => {
  it("stores tagged observations for the assignee, skips a repeated id, and drops the oldest past the cap", async () => {
    const s = await setup({ cap: 3 });
    const first = await s.post(s.cast.wolves.alpha!, { observations: obs(2, s.id), pending: 4 });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ accepted: 2, duplicates: 0, dropped: 0, stored: 2 });
    const again = await s.post(s.cast.wolves.alpha!, {
      observations: [...obs(2, s.id), { id: "o2", content: "seen 2", work: s.id }, { id: "o3", content: "seen 3", work: s.id }],
    });
    expect(await again.json()).toEqual({ accepted: 2, duplicates: 2, dropped: 1, stored: 3 });
    const read = (await (await s.get()).json()) as { observations: { id: string }[]; pending: number | null };
    expect(read.observations.map((o) => o.id)).toEqual(["o1", "o2", "o3"]);
    expect(read.pending).toBe(4);
  });

  it("refuses a pool for a new item past the total cap with 413 too_large, while an item that has a pool keeps taking pushes", async () => {
    const s = await setup({ maxItems: 1 });
    const other = createWork(s.roots, { kind: "task", domain: FIXTURE_DOMAIN, title: "task y", assignee: "alpha", successCriteria: "ok" } as never)
      .id as string;
    expect((await s.post(s.cast.wolves.alpha!, { observations: obs(1, s.id) })).status).toBe(200);
    const res = await fetch(`${s.hub.url}/v1/work/${other}/observations`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...s.cast.wolves.alpha! },
      body: JSON.stringify({ observations: obs(1, other) }),
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: { code: "too_large" } });
    expect((await s.post(s.cast.wolves.alpha!, { observations: [{ id: "more", content: "x", work: s.id }] })).status).toBe(200);
  });

  it("a damaged pool file is moved aside, not silently reset", async () => {
    const s = await setup();
    mkdirSync(join(s.dir, "work-observations"), { recursive: true });
    writeFileSync(join(s.dir, "work-observations", `${s.id}.json`), "{ not json");
    expect(((await (await s.get()).json()) as { observations: unknown[] }).observations).toEqual([]);
    expect(readdirSync(join(s.dir, "work-observations")).some((n) => n.startsWith(`${s.id}.json.corrupt-`))).toBe(true);
  });

  it("refuses an untagged observation with a typed 400 and stores nothing from that post", async () => {
    const s = await setup();
    const res = await s.post(s.cast.wolves.alpha!, {
      observations: [
        { id: "a", content: "tagged", work: s.id },
        { id: "b", content: "no tag" },
      ],
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; details?: { code?: string; ids?: string } } };
    expect(body.error.code).toBe("invalid_request");
    expect(body.error.details).toMatchObject({ code: "untagged_observation", ids: "b" });
    expect(((await (await s.get()).json()) as { observations: unknown[] }).observations).toEqual([]);
  });

  it("refuses a wolf that is not the item's assignee", async () => {
    const s = await setup();
    const res = await s.post(s.cast.wolves.ranger!, { observations: obs(1, s.id) });
    expect(res.status).toBe(403);
  });

  it("flush asks the assignee's machine to push, and answers with what the hub then holds", async () => {
    const s = await setup();
    const m = await s.machine();
    const flushing = s.post(s.cast.operator, undefined, "/flush");
    await eventually(() => m.cmds().length === 1, "cmd frame");
    const cmd = m.cmds()[0]!;
    expect(cmd.kind).toBe("observations.flush");
    expect(cmd.args).toEqual({ workId: s.id, wolf: "alpha" });
    // The wolf pushes during the command, then workerd answers.
    expect((await s.post(s.cast.wolves.alpha!, { observations: obs(2, s.id), pending: 0 })).status).toBe(200);
    m.ws.send(JSON.stringify({ t: "cmd.result", id: cmd.id, ok: true, data: { pushed: 2 } }));
    const res = await flushing;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ flushed: 2, stored: 2 });
  });

  it("an offline wolf's machine yields a warning with the last known pending count", async () => {
    const s = await setup();
    await s.post(s.cast.wolves.alpha!, { observations: obs(1, s.id), pending: 5 });
    const res = await s.post(s.cast.operator, undefined, "/flush");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ flushed: 0, stored: 1, warning: { code: "wolf_offline", pending: 5 } });
  });

  it("a machine that never answers yields a timeout warning", async () => {
    const s = await setup({ commandTimeoutMs: 150 });
    await s.machine();
    const res = await s.post(s.cast.operator, undefined, "/flush");
    expect(await res.json()).toMatchObject({ flushed: 0, warning: { code: "flush_timeout" } });
  });
});
