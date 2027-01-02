/** Changed workspace instructions reach an already open thread on its next idle turn; nothing else reconfigures it. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { fauxAssistantMessage, fauxText, fauxToolCall, type FauxResponseStep } from "./testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "./testing/test-wolf.js";

const live: TestWolf[] = [];
const hubs: Server[] = [];
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(live.splice(0).map((w) => w.stop()));
  for (const s of hubs.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

/** A stand-in hub: one workspace instructions doc and the event stream. */
async function fakeHub(initial: string) {
  const streams: ServerResponse[] = [];
  let text = initial;
  let revision = 1;
  let seq = 0;
  let rules: string | undefined;
  const server = createServer((req, res) => {
    const path = req.url!.split("?")[0]!;
    const json = (body: unknown, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (path === "/v1/events") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(":ok\n\n");
      streams.push(res);
    } else if (/\/instructions$/.test(path)) {
      const doc = { name: "instructions", text, revision, updatedAt: new Date().toISOString(), updatedBy: "o", deleted: false, bytes: text.length };
      json({ instructions: doc, standards: rules === undefined ? [] : [{ ...doc, name: "rules", text: rules, bytes: rules.length }] });
    } else if (/^\/v1\/workspaces\/[^/]+$/.test(path)) json({});
    else json({ error: { code: "not_found", message: "no" } }, 404);
  });
  hubs.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  /** Save new instructions (or none) and announce the change for `workspace`. */
  const change = (workspace: string, next = text, nextRules = rules) => {
    rules = nextRules;
    if (next !== text) revision++;
    text = next;
    const id = `1:${++seq}`;
    const type = "workspace.instructions-changed";
    const data = { workspace, name: "instructions", revision, deleted: false };
    const ev = { id, type, at: new Date().toISOString(), workspace, actor: { kind: "system", id: "hub" }, data };
    for (const s of streams) s.write(`id: ${id}\nevent: ${type}\ndata: ${JSON.stringify(ev)}\n\n`);
  };
  const env = { WOLFPACK_HUB_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, WOLFPACK_HUB_TOKEN: "t" };
  return { env, change, connected: () => streams.length > 0 };
}

async function boot() {
  const hub = await fakeHub("rules one");
  const released: string[] = [];
  const script = Array.from({ length: 64 }, () => fauxAssistantMessage([fauxText("ok")]));
  const w = await startTestWolf({ script, env: hub.env, modelRelease: (id) => void released.push(id) });
  live.push(w);
  await expect.poll(hub.connected).toBe(true);
  return { hub, w, released };
}

/** The wolf's workspace id is the name of its cwd (`work` in a test wolf). */
const WORKSPACE = "work";

async function check({ hub, w, released }: Awaited<ReturnType<typeof boot>>, threadId: string, conversationId: () => string) {
  const turn = async () => {
    await w.client.submit(threadId, "go", { whenBusy: "reject" });
    for await (const _ of w.client.watchTurn(threadId));
  };
  const prompt = async () => {
    const conv = await w.wolf.engine.conversations.get(conversationId() as typeof w.wolf.conversation.id);
    const watch = await conv!.watch();
    await watch.stop();
    return watch.snapshot.agent.instructions as string;
  };
  await turn();
  expect(await prompt()).toContain("rules one");

  hub.change(WORKSPACE, "rules two");
  // The event only marks the copy stale, so the turns are the one place to see it arrive.
  await expect
    .poll(async () => {
      await turn();
      return prompt();
    })
    .toContain("rules two");

  const n = released.length;
  hub.change(WORKSPACE); // announced again, same text
  await turn();
  await turn();
  expect(released).toHaveLength(n);
}

describe("workspace rules", () => {
  it("reach the open home thread on its next turn, and a sub-agent spawned after that", async () => {
    const hub = await fakeHub("rules one");
    const root = mkdtempSync(join(tmpdir(), "test-wolf-"));
    roots.push(root);
    mkdirSync(join(root, "agent", "agents"), { recursive: true });
    writeFileSync(join(root, "agent", "agents", "tester.md"), "---\nname: tester\ndescription: t\nmodel: fast\ntools: read\n---\n\nDo the brief.\n");
    const step: FauxResponseStep = (ctx) => {
      const last = ctx.messages.at(-1)!;
      return last.role === "user" && JSON.stringify(last.content).includes("spawn now")
        ? fauxAssistantMessage(fauxToolCall("subagent", { agent: "tester", task: "look" }), { stopReason: "toolUse" })
        : fauxAssistantMessage([fauxText("ok")]);
    };
    const w = await startTestWolf({ script: Array.from({ length: 64 }, () => step), env: hub.env, root });
    live.push(w);
    await expect.poll(hub.connected).toBe(true);
    const promptOf = async (id: string) => {
      const conv = await w.wolf.engine.conversations.get(id as unknown as typeof w.wolf.conversation.id);
      const watch = await conv!.watch();
      await watch.stop();
      return watch.snapshot.agent.instructions as string;
    };
    const home = w.wolf.conversation.id as unknown as string;
    await w.submit("go");
    expect(await promptOf(home)).not.toContain("Workspace rules (set by the owner)");

    hub.change(WORKSPACE, undefined, "One change per pull request.");
    await expect
      .poll(async () => {
        await w.submit("go");
        return promptOf(home);
      })
      .toContain("One change per pull request.");

    await w.submit("spawn now");
    const [child] = await w.client.listChildren!(w.home);
    const childId = w.wolf.server.threads.get(child!.id)!.conv.id as unknown as string;
    expect(await promptOf(childId)).toContain("# Workspace rules (set by the owner)");
    expect(await promptOf(childId)).toContain("One change per pull request.");
  });
});

describe("changed workspace instructions", () => {
  it("reach the open home thread, which is not reconfigured otherwise", async () => {
    const t = await boot();
    await check(t, t.w.home, () => t.w.wolf.conversation.id as unknown as string);
  });

  it("reach an open feature thread, which is not reconfigured otherwise", async () => {
    const t = await boot();
    const feat = await t.w.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-feat0001" });
    await check(t, feat.id, () => t.w.wolf.server.threads.get(feat.id)!.conv.id as unknown as string);
  });
});
