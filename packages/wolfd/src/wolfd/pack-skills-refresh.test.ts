/** A pack or own skill change reaches the prompt on the next turn, with and without workspace instructions; nothing else reconfigures. */
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fauxAssistantMessage, fauxText, fauxToolCall, type FauxResponseStep } from "./testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "./testing/test-wolf.js";

const live: TestWolf[] = [];
const hubs: Server[] = [];
afterEach(async () => {
  await Promise.all(live.splice(0).map((w) => w.stop()));
  for (const s of hubs.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

const md = (description: string) => `---\ndescription: ${description}\n---\nBody\n`;

/** A stand-in hub: pack skills, one workspace instructions doc (when set) and the event stream. */
async function fakeHub() {
  const state = { skills: [] as { name: string; text: string }[], instructions: undefined as string | undefined, fail: false, failed: 0 };
  const streams: ServerResponse[] = [];
  let seq = 0;
  const doc = (name: string, text: string) => ({
    name,
    text,
    revision: ++seq,
    updatedAt: new Date().toISOString(),
    updatedBy: "o",
    deleted: false,
    bytes: text.length,
  });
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
    } else if (path === "/v1/pack/skills" && state.fail) {
      state.failed++;
      json({ error: { code: "internal", message: "down" } }, 500);
    } else if (path === "/v1/pack/skills") json({ skills: state.skills.map((s) => doc(s.name, s.text)) });
    else if (/\/instructions$/.test(path) && state.instructions) json({ instructions: doc("instructions", state.instructions), standards: [] });
    else if (/^\/v1\/workspaces\/[^/]+$/.test(path)) json({});
    else json({ error: { code: "not_found", message: "no" } }, 404);
  });
  hubs.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const emit = (type: string, data: unknown, workspace?: string) => {
    const id = `1:${++seq}`;
    const ev = { id, type, at: new Date().toISOString(), ...(workspace ? { workspace } : {}), actor: { kind: "system", id: "hub" }, data };
    for (const s of streams) s.write(`id: ${id}\nevent: ${type}\ndata: ${JSON.stringify(ev)}\n\n`);
  };
  const env = { WOLFPACK_HUB_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, WOLFPACK_HUB_TOKEN: "t" };
  return { state, env, emit, connected: () => streams.length > 0 };
}

async function until(cond: () => unknown) {
  const end = Date.now() + 4000;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 15));
  }
}

const reply = () => fauxAssistantMessage([fauxText("ok")]);

async function prompt(w: TestWolf, conv = w.wolf.conversation) {
  const watch = await conv.watch();
  await watch.stop();
  return watch.snapshot.agent.instructions as string;
}

async function boot(hub: Awaited<ReturnType<typeof fakeHub>>, step: FauxResponseStep | ReturnType<typeof reply> = reply()) {
  const released: string[] = [];
  const w = await startTestWolf({ script: Array.from({ length: 64 }, () => step), env: hub.env, modelRelease: (id) => void released.push(id) });
  live.push(w);
  await until(hub.connected);
  return { w, released };
}

const ownSkill = (w: TestWolf, description: string) => {
  const dir = join(w.wolf.config.den, "skills", "mine");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), md(description));
};

describe("skill changes reach the next turn", () => {
  it("without workspace instructions: own and pack skills, and no reconfigure when nothing changed", async () => {
    const hub = await fakeHub();
    const { w, released } = await boot(hub);
    await w.submit("one");
    expect(released).toEqual([]);

    ownSkill(w, "written after boot");
    await w.submit("two");
    expect(await prompt(w)).toContain("written after boot");

    hub.state.skills = [{ name: "deploy", text: md("shipped by the pack") }];
    hub.emit("pack.skills-changed", { id: "deploy", revision: 1, deleted: false });
    // The event only marks the cache stale, so the turns are the one place to see it arrive.
    await until(async () => {
      await w.submit("three");
      return (await prompt(w)).includes("shipped by the pack");
    });

    const n = released.length;
    await w.submit("four");
    expect(released).toHaveLength(n);
  });

  it("switching a skill to typed only, and nothing else, takes it out of the next turn's prompt", async () => {
    const hub = await fakeHub();
    const { w } = await boot(hub);
    ownSkill(w, "switched later");
    await w.submit("one");
    expect(await prompt(w)).toContain("switched later");

    const file = join(w.wolf.config.den, "skills", "mine", "SKILL.md");
    writeFileSync(file, md("switched later").replace("---\n", "---\ndisable-model-invocation: true\n"));
    await w.submit("two");
    expect(await prompt(w)).not.toContain("switched later");
  });

  it("with workspace instructions: a feature thread gets the change too", async () => {
    const hub = await fakeHub();
    hub.state.instructions = "hub rules";
    const { w } = await boot(hub);
    const feat = await w.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-feat0001" });
    const turn = async (text: string) => {
      await w.client.submit(feat.id, text, { whenBusy: "reject" });
      for await (const _ of w.client.watchTurn(feat.id));
    };
    await turn("one");
    ownSkill(w, "written after boot");
    await turn("two");
    const conv = await w.wolf.engine.conversations.get(w.wolf.server.threads.get(feat.id)!.conv.id);
    expect(await prompt(w, conv!)).toContain("written after boot");
    expect(await prompt(w, conv!)).toContain("hub rules");
  });

  it("an event alone updates the skill list and what /name gives a sub-agent", async () => {
    const hub = await fakeHub();
    hub.state.skills = [{ name: "deploy", text: md("old") + "OLD-BODY\n" }];
    const given: string[] = [];
    const { w } = await boot(hub, (ctx) => {
      const last = ctx.messages[ctx.messages.length - 1]!;
      const text = typeof last.content === "string" ? last.content : last.content.map((b) => (b.type === "text" ? b.text : "")).join("");
      given.push(text);
      return last.role === "user" && text === "spawn"
        ? fauxAssistantMessage(fauxToolCall("subagent", { agent: "tester", task: "look", name: "tester" }), { stopReason: "toolUse" })
        : reply();
    });
    const agents = join(w.root, "agent", "agents");
    mkdirSync(agents, { recursive: true });
    writeFileSync(join(agents, "tester.md"), "---\nname: tester\ndescription: t\nmodel: fast\ntools: read\n---\n\nYou test.\n");
    await w.submit("spawn");
    const child = async () => (await w.client.listChildren!(w.home))[0]!;
    await until(async () => (await child()).state === "done");
    // the parent's turn over the child's result is over too: no turn is left to refresh anything
    await until(() => given.some((t) => t.includes("completed")));
    await until(async () => !(await w.client.getThread(w.home)).busy);

    hub.state.skills = [
      { name: "deploy", text: md("new") + "NEW-BODY\n" },
      { name: "added", text: md("fresh") },
    ];
    hub.emit("pack.skills-changed", { id: "deploy", revision: 2, deleted: false });
    await until(async () => (await w.client.v1.wolves.listSkills({ path: { name: "testwolf" } })).skills.some((s) => s.id === "added"));
    await w.client.submit((await child()).id, "/deploy", { whenBusy: "reject" });
    await until(() => given.some((t) => t.includes("NEW-BODY")));
    expect(given.join()).not.toContain("OLD-BODY");
  });

  it("a refresh that failed is retried on the next turn", async () => {
    const hub = await fakeHub();
    const { w } = await boot(hub);
    hub.state.fail = true;
    hub.state.skills = [{ name: "deploy", text: md("shipped by the pack") }];
    hub.emit("pack.skills-changed", { id: "deploy", revision: 1, deleted: false });
    await until(async () => {
      await w.submit("one");
      return hub.state.failed > 0;
    });
    hub.state.fail = false;
    await until(async () => {
      await w.submit("two");
      return (await prompt(w)).includes("shipped by the pack");
    });
  });
});
