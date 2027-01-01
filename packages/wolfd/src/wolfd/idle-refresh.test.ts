/** A message after an idle minute goes out with what the wolf has; only a change the hub announced is waited for. */
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage, fauxText, fauxToolCall, type FauxResponseStep } from "./testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "./testing/test-wolf.js";

const live: TestWolf[] = [];
const hubs: Server[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(live.splice(0).map((w) => w.stop()));
  for (const s of hubs.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fakeHub() {
  const state = { text: "rules one", hold: false, asked: 0, fail: false, holdOnConnect: false, down: false, abandoned: 0, delay: 0 };
  const held: (() => void)[] = [];
  const streams: ServerResponse[] = [];
  const server = createServer((req, res) => {
    const path = req.url!.split("?")[0]!;
    const json = (body: unknown, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (path === "/v1/events") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (state.down) return void res.end();
      streams.push(res);
      // As the real hub: a first connection's made-up cursor is answered with `resync`, then the opening comment.
      if (req.headers["last-event-id"] === "0:0") {
        if (state.holdOnConnect) state.hold = true;
        send("resync", {}, res);
      }
      res.write(": connected\n\n");
    } else if (/\/instructions$/.test(path)) {
      state.asked++;
      const text = state.text;
      const doc = { name: "instructions", text, revision: 1, updatedAt: new Date().toISOString(), updatedBy: "o", deleted: false, bytes: text.length };
      const answer = () => json({ instructions: doc, standards: [{ ...doc, name: "house" }] });
      if (state.delay) setTimeout(() => (state.fail ? json({ error: { code: "internal", message: "boom" } }, 500) : answer()), state.delay);
      else if (state.fail) json({ error: { code: "internal", message: "boom" } }, 500);
      else if (state.hold) {
        held.push(answer);
        res.on("close", () => void (res.writableEnded || state.abandoned++));
      } else answer();
    } else if (path === "/v1/pack/skills") json({ skills: [] });
    else if (/^\/v1\/workspaces\/[^/]+$/.test(path)) json({});
    else json({ error: { code: "not_found", message: "no" } }, 404);
  });
  hubs.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const release = () => {
    state.hold = false;
    for (const a of held.splice(0)) a();
  };
  let seq = 0;
  const send = (type: string, data: object, to?: ServerResponse) => {
    const id = `1:${++seq}`;
    const ev = { id: type === "resync" ? seq : id, type, at: new Date().toISOString(), workspace: "work", actor: { kind: "system", id: "hub" }, data };
    for (const s of to ? [to] : streams) s.write(`id: ${id}\nevent: ${type}\ndata: ${JSON.stringify(ev)}\n\n`);
  };
  const announce = () => send("workspace.instructions-changed", { workspace: "work", name: "instructions", revision: 2, deleted: false });
  const beat = () => streams.forEach((s) => s.write(": ka\n\n"));
  const drop = () => {
    state.down = true;
    for (const s of streams.splice(0)) s.end();
  };
  /** The stream can be opened again; the client retries only after its backoff. */
  const restore = () => void (state.down = false);
  const env = { WOLFPACK_HUB_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, WOLFPACK_HUB_TOKEN: "t" };
  return { state, env, release, announce, beat, drop, restore, send, server, connected: () => streams.length > 0 };
}

async function boot(step?: (n: number) => Promise<ReturnType<typeof fauxAssistantMessage> | undefined>, holdOnConnect = false) {
  const hub = await fakeHub();
  hub.state.holdOnConnect = holdOnConnect;
  const prompts: string[] = [];
  const answer: FauxResponseStep = async (ctx) => {
    prompts.push(JSON.stringify(ctx.messages.filter((m) => (m.role as string) === "system")));
    return (await step?.(prompts.length)) ?? fauxAssistantMessage([fauxText("ok")]);
  };
  const w = await startTestWolf({ script: Array.from({ length: 64 }, () => answer), env: hub.env });
  live.push(w);
  await expect.poll(hub.connected).toBe(true);
  // The connection's resync has its own refresh: let it land.
  await sleep(100);
  const turn = async (threadId = w.home) => {
    await w.client.submit(threadId, "go", { whenBusy: "reject" });
    for await (const _ of w.client.watchTurn(threadId));
  };
  /** The clock jumps with nothing heard meanwhile: the machine slept, or the event stream went silently dead. */
  const unheard = () => {
    const later = Date.now() + 120_000;
    vi.spyOn(Date, "now").mockReturnValue(later);
  };
  /** An idle spell on a healthy stream: the clock moves on and the hub's keepalives keep arriving. */
  const idle = async () => {
    unheard();
    hub.beat();
    await sleep(100);
  };
  return { hub, w, prompts, turn, idle, unheard };
}

const SOON = { timeout: 1_000 };

describe("a message after an idle minute", () => {
  it("is not held for a hub that does not answer, and the answer applies from the next turn, never within one", async () => {
    let t!: Awaited<ReturnType<typeof boot>>;
    t = await boot(async (n) => {
      if (n !== 2) return undefined;
      t.hub.release();
      await sleep(200);
      return fauxAssistantMessage(fauxToolCall("read", { path: "nothing-here" }), { stopReason: "toolUse" });
    });
    await t.turn();
    t.hub.state.text = "rules two";
    t.hub.state.hold = true;
    await t.idle();

    const done = t.turn();
    await expect.poll(() => t.prompts.length, SOON).toBeGreaterThanOrEqual(2);
    await done;
    expect(t.prompts).toHaveLength(3);
    expect(t.prompts[2]).toBe(t.prompts[1]);
    expect(t.prompts[2]).toContain("rules one");
    expect(t.prompts[2]).not.toContain("rules two");

    await t.turn();
    expect(t.prompts.at(-1)).toContain("rules two");
  });

  it("sent to two threads at once asks the hub once", async () => {
    const t = await boot();
    const feat = await t.w.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-feat0001" });
    const before = t.hub.state.asked;
    t.hub.state.hold = true;
    await t.idle();
    await Promise.all([t.turn(), t.turn(feat.id)]);
    t.hub.release();
    expect(t.hub.state.asked - before).toBe(1);
  });
});

/** Announces a change to a hub that has gone quiet, and lets one turn's wait for it run out. */
async function givenUp() {
  const t = await boot();
  await t.turn();
  t.hub.state.text = "rules two";
  t.hub.state.hold = true;
  t.hub.announce();
  await sleep(200);
  await t.turn();
  return t;
}

/** Whether a turn sent now is held back for the hub: no model call half a second later. */
async function held(t: Awaited<ReturnType<typeof boot>>) {
  const calls = t.prompts.length;
  const turn = t.turn();
  await sleep(500);
  const waiting = t.prompts.length === calls;
  await turn;
  return waiting;
}

describe("a change the hub announced", () => {
  it("is waited for, but not again once the hub has let one wait run out", async () => {
    const t = await boot();
    await t.turn();
    t.hub.state.hold = true;
    t.hub.announce();
    await sleep(200);
    expect(await held(t)).toBe(true);
    expect(await held(t)).toBe(false);
  });

  it.each([
    ["the instructions", (t: Awaited<ReturnType<typeof boot>>) => t.hub.announce()],
    ["the pack skills", (t: Awaited<ReturnType<typeof boot>>) => t.hub.send("pack.skills-changed", { id: "deploy", revision: 1, deleted: false })],
  ])("is waited for again once the hub speaks of %s", async (_, speak) => {
    const t = await givenUp();
    speak(t);
    await sleep(200);
    expect(await held(t)).toBe(true);
  });

  it("is waited for when it arrives during a wait that then runs out", async () => {
    const t = await boot();
    await t.turn();
    t.hub.state.hold = true;
    t.hub.announce();
    await sleep(200);
    const first = t.turn();
    await sleep(500);
    t.hub.announce();
    await first;
    expect(await held(t)).toBe(true);
  });

  it("is not lost when the fetch fails: turns stop waiting and ask again behind themselves", async () => {
    const t = await boot();
    await t.turn();
    t.hub.state.text = "rules two";
    t.hub.state.fail = true;
    t.hub.announce();
    await sleep(200);
    await t.turn();
    const asked = t.hub.state.asked;
    await t.turn();
    expect(t.hub.state.asked).toBeGreaterThan(asked);
    t.hub.state.fail = false;
    t.hub.state.hold = true;
    expect(await held(t)).toBe(false);
    t.hub.release();
    await sleep(200);
    await t.turn();
    expect(t.prompts.at(-1)).toContain("rules two");
  });

  it("is fetched after a resync without waiting for a turn", async () => {
    const t = await boot();
    await t.turn();
    t.hub.state.text = "rules two";
    const asked = t.hub.state.asked;
    t.hub.send("resync", {});
    await expect.poll(() => t.hub.state.asked, SOON).toBeGreaterThan(asked);
    await sleep(200);
    await t.turn();
    expect(t.prompts.at(-1)).toContain("rules two");
  });

  it("is not made up by the first connection's resync, and the next real one is still waited for", async () => {
    const t = await boot(undefined, true);
    const first = t.turn();
    await expect.poll(() => t.prompts.length, SOON).toBe(1);
    await first;
    t.hub.announce();
    await sleep(200);
    expect(await held(t)).toBe(true);
  });

  it("is given up on shutdown, so nothing is written afterwards", async () => {
    const t = await boot();
    t.hub.state.hold = true;
    t.hub.announce();
    await sleep(200);
    const turn = t.turn();
    await turn;
    live.splice(0);
    await t.w.stop();
    await expect.poll(() => t.hub.state.abandoned, SOON).toBeGreaterThan(0);
  });
});

describe("a change the event stream may have missed", () => {
  /** A hub that has a new text, has announced nothing and answers only after `ms`. */
  const changed = (t: Awaited<ReturnType<typeof boot>>, ms = 400) => {
    t.hub.state.text = "rules two";
    t.hub.state.hold = true;
    setTimeout(t.hub.release, ms);
  };

  it("reaches the first message after a sleep or a silently dead stream", async () => {
    const t = await boot();
    await t.turn();
    changed(t);
    t.unheard();
    await t.turn();
    expect(t.prompts.at(-1)).toContain("rules two");
  });

  it("reaches the first message after the stream dropped, however fresh the last refresh is", async () => {
    const t = await boot();
    await t.turn();
    t.hub.drop();
    await sleep(100);
    changed(t);
    await t.turn();
    expect(t.prompts.at(-1)).toContain("rules two");
  });

  it("reaches the first message after a sleep that follows a wait which ran out", async () => {
    const t = await givenUp();
    t.hub.release();
    t.hub.beat();
    await sleep(200);
    await t.turn();
    changed(t);
    t.unheard();
    t.hub.state.text = "rules three";
    await t.turn();
    expect(t.prompts.at(-1)).toContain("rules three");
  });

  it("holds one message of a burst when the stream is down and the hub does not answer", async () => {
    const t = await boot();
    await t.turn();
    t.hub.drop();
    await sleep(100);
    t.hub.state.hold = true;
    expect(await held(t)).toBe(true);
    expect(await held(t)).toBe(false);
    expect(await held(t)).toBe(false);
  });

  it("is still looked for when the clock was set back over a dead stream", async () => {
    const t = await boot();
    await t.turn();
    changed(t);
    const earlier = Date.now() - 3_600_000;
    vi.spyOn(Date, "now").mockReturnValue(earlier);
    await t.turn();
    expect(t.prompts.at(-1)).toContain("rules two");
  });

  it("holds one message for a hub that does not answer, and no later one until the hub is heard again", async () => {
    const t = await boot();
    await t.turn();
    t.hub.state.hold = true;
    t.unheard();
    expect(await held(t)).toBe(true);
    t.unheard();
    expect(await held(t)).toBe(false);
    t.hub.beat();
    await sleep(100);
    t.hub.release();
    await sleep(100);
    t.hub.state.hold = true;
    t.unheard();
    expect(await held(t)).toBe(true);
  });
});

describe("a hub that answers again while its event stream stays down", () => {
  const downAndHung = async (step?: Parameters<typeof boot>[0]) => {
    const t = await boot(step);
    await t.turn();
    t.hub.drop();
    await sleep(100);
    t.hub.state.hold = true;
    return t;
  };
  /** One message gives up on the hub, which then answers; the next one's refresh completes behind it. */
  const recover = async (t: Awaited<ReturnType<typeof boot>>) => {
    expect(await held(t)).toBe(true);
    t.hub.release();
    await sleep(100);
    await t.turn();
    await sleep(100);
  };

  it("is waited for again by a message", async () => {
    const t = await downAndHung();
    await recover(t);
    t.hub.state.text = "rules two";
    t.hub.state.delay = 400;
    await t.turn();
    expect(t.prompts.at(-1)).toContain("rules two");
  });

  it("is waited for again by a spawn", async () => {
    let spawning = false;
    let t!: Awaited<ReturnType<typeof boot>>;
    t = await downAndHung(async () => {
      if (!spawning) return undefined;
      spawning = false;
      t.hub.state.text = "rules two";
      t.hub.state.delay = 400;
      return fauxAssistantMessage(fauxToolCall("subagent", { agent: "tester", task: "look", name: "tester" }), { stopReason: "toolUse" });
    });
    addTester(t.w);
    await recover(t);
    spawning = true;
    await t.turn();
    await expect.poll(() => t.prompts.find((p) => p.includes("You test."))).toContain("rules two");
  });

  it("costs one wait, not one per message, when every answer is slower than the wait", async () => {
    const t = await boot();
    await t.turn();
    t.hub.drop();
    await sleep(100);
    t.hub.state.delay = 3_000;
    expect(await held(t)).toBe(true);
    // Joins the fetch that is still out, and sees it answered soon after.
    expect(await held(t)).toBe(false);
    await sleep(1_000);
    expect(await held(t)).toBe(false);
  });

  it("is given up on when its failure takes most of the wait", async () => {
    const t = await boot();
    await t.turn();
    t.hub.drop();
    await sleep(100);
    t.hub.state.fail = true;
    t.hub.state.delay = 1_600;
    expect(await held(t)).toBe(true);
    expect(await held(t)).toBe(false);
  });
});

/** An agent that carries the hub's `house` standard, which a sub-agent keeps for its whole run. */
function addTester(w: TestWolf) {
  const agents = join(w.root, "agent", "agents");
  mkdirSync(agents, { recursive: true });
  writeFileSync(join(agents, "tester.md"), "---\nname: tester\ndescription: t\nmodel: fast\ntools: read\nstandards: house\n---\n\nYou test.\n");
}

describe("a sub-agent spawn", () => {
  const spawn = async (afterIdle: boolean) => {
    let t!: Awaited<ReturnType<typeof boot>>;
    t = await boot(async (n) => {
      if (n !== 2) return undefined;
      if (afterIdle) await t.idle();
      t.hub.state.text = "rules two";
      t.hub.state.hold = true;
      setTimeout(t.hub.release, 400);
      return fauxAssistantMessage(fauxToolCall("subagent", { agent: "tester", task: "look", name: "tester" }), { stopReason: "toolUse" });
    });
    addTester(t.w);
    await t.turn();
    return t;
  };
  const childPrompt = (t: Awaited<ReturnType<typeof boot>>) => t.prompts.find((p) => p.includes("You test."));

  it("waits for the refresh its age calls for", async () => {
    const t = await spawn(true);
    await t.turn();
    await expect.poll(() => childPrompt(t)).toContain("rules two");
  });

  it("waits for the age refresh a turn left running behind it", async () => {
    const t = await spawn(false);
    await t.idle();
    await t.turn();
    await expect.poll(() => childPrompt(t)).toContain("rules two");
  });

  it("is not held again for a hub that a turn has just given up on with the stream down", async () => {
    let t!: Awaited<ReturnType<typeof boot>>;
    let returned = 0;
    let spawned = 0;
    t = await boot(async (n) => {
      if (n === 3) spawned = performance.now();
      if (n !== 2) return undefined;
      returned = performance.now();
      return fauxAssistantMessage(fauxToolCall("subagent", { agent: "tester", task: "look", name: "tester" }), { stopReason: "toolUse" });
    });
    addTester(t.w);
    await t.turn();
    t.hub.drop();
    await sleep(100);
    t.hub.state.hold = true;
    await t.turn();
    await expect.poll(() => spawned).toBeGreaterThan(0);
    expect(spawned - returned).toBeLessThan(1_000);
  });

  it("does not stop later turns from waiting when its own shorter wait runs out", async () => {
    let t!: Awaited<ReturnType<typeof boot>>;
    t = await boot(async (n) => {
      if (n !== 2) return undefined;
      t.hub.state.hold = true;
      t.hub.announce();
      await sleep(200);
      return fauxAssistantMessage(fauxToolCall("subagent", { agent: "tester", task: "look", name: "tester" }), { stopReason: "toolUse" });
    });
    addTester(t.w);
    await t.turn();
    await t.turn();
    await expect.poll(() => childPrompt(t)).toContain("You test.");
    await expect.poll(async () => (await t.w.client.getThread(t.w.home)).busy).toBe(false);
    expect(await held(t)).toBe(true);
  });
});
