/** POST /v1/loops/draft on a real hub: the owner's description goes to the chosen wolf's machine as loop.draft and the checked draft comes back; nothing is saved (work-wolfpack-z13FpiK). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import WebSocket from "ws";
import { LINK_PROTOCOL_VERSION, parseLinkFrame, type LinkFrame } from "@wolfpack/protocol";
import { createHubServer, type HubServer } from "../../server.js";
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

const good = { title: "Digest", prompt: "Summarise.", repeat: "0 8 * * *", whenBusy: "wait", ifOffline: "skip", durationMinutes: 30 };

async function setup(answer: (c: Extract<LinkFrame, { t: "cmd" }>) => unknown | undefined, opts: { connect?: boolean; commands?: string[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hubd-draft-"));
  tmp.push(dir);
  const hub = await createHubServer({ dataDir: dir, commandTimeoutMs: 300 });
  servers.push(hub);
  const cast = await wolfCast(hub, ["alpha"], FIXTURE_DOMAIN);
  const cmds: Extract<LinkFrame, { t: "cmd" }>[] = [];
  if (opts.connect !== false) {
    const ws = new WebSocket(hub.url.replace("http", "ws") + "/v1/link", { headers: { Authorization: cast.wolves.alpha!.Authorization! } });
    sockets.push(ws);
    ws.on("message", (d) => {
      const p = parseLinkFrame(d.toString());
      if (!p.ok || p.frame.t !== "cmd") return;
      cmds.push(p.frame);
      const r = answer(p.frame);
      if (r !== undefined) ws.send(JSON.stringify(r));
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
        commands: opts.commands ?? ["loop.draft"],
      }),
    );
    await new Promise((r) => setTimeout(r, 150));
  }
  const post = (who: Record<string, string>, body: unknown = { wolf: "alpha", domain: FIXTURE_DOMAIN, description: "a daily digest" }) =>
    fetch(`${hub.url}/v1/loops/draft`, { method: "POST", headers: { "Content-Type": "application/json", ...who }, body: JSON.stringify(body) });
  const workCount = async () => ((await (await fetch(`${hub.url}/v1/work`, { headers: cast.operator })).json()) as any).items?.length ?? 0;
  return { cast, post, cmds, workCount };
}

it("relays the owner's description to the wolf and returns its draft, writing nothing; a wolf token is refused", async () => {
  const s = await setup((c) => ({ t: "cmd.result", id: c.id, ok: true, data: good }));
  const before = await s.workCount();
  const res = await s.post(s.cast.operator);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual(good);
  expect(s.cmds[0]).toMatchObject({ kind: "loop.draft", args: { wolf: "alpha", domain: FIXTURE_DOMAIN, description: "a daily digest" } });
  expect(await s.workCount()).toBe(before);
  expect((await s.post(s.cast.wolves.alpha!)).status).toBe(403);
});

it("passes the pack time zone in the command args", async () => {
  const s = await setup((c) => ({ t: "cmd.result", id: c.id, ok: true, data: good }));
  await s.post(s.cast.operator);
  expect(s.cmds[0]!.args).toMatchObject({ timezone: expect.stringMatching(/^[A-Za-z_]+(\/[A-Za-z_+-]+)*$/) });
});

it("answers 409 'update the wolf' for a wolf without loop.draft, 404 for an unknown wolf and 400 for a domain that is not the wolf's", async () => {
  const s = await setup(() => undefined, { commands: [] });
  const res = await s.post(s.cast.operator);
  expect(res.status).toBe(409);
  expect(JSON.stringify(await res.json())).toContain("update the wolf");
  expect((await s.post(s.cast.operator, { wolf: "ghost", domain: FIXTURE_DOMAIN, description: "x" })).status).toBe(404);
  expect((await s.post(s.cast.operator, { wolf: "alpha", domain: "elsewhere", description: "x" })).status).toBe(400);
  expect(s.cmds).toHaveLength(0);
});

it("maps an offline wolf to 409, a silent one to 504, and a draft with an invalid cron to 502", async () => {
  const off = await setup(() => undefined, { connect: false });
  expect((await off.post(off.cast.operator)).status).toBe(409);
  const silent = await setup(() => undefined);
  expect((await silent.post(silent.cast.operator)).status).toBe(504);
  const bad = await setup((c) => ({ t: "cmd.result", id: c.id, ok: true, data: { ...good, repeat: "99 99 * * *" } }));
  expect((await bad.post(bad.cast.operator)).status).toBe(502);
});
