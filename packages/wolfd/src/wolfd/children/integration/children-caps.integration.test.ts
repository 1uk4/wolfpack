/**
 * Subagent concurrency caps and the queue, on real wolves (startTestWolf: real sqlite + pi-durable, scripted model):
 * the per-wolf cap, the per-host cap (two wolves sharing a slot dir), FIFO order, queue positions, restart with a
 * queued child, stale-slot recovery.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, utimesSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AnyThreadSummary, WolfEvent } from "@wolfpack/protocol";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "../../testing/scripted-model.js";
import { SlotPool } from "../subagent-slots.js";
import type { ChildCtx } from "../child-ctx.js";
import type { ThreadRuntime } from "../../threads/thread.js";
import { cancelIfStopped, flushPending } from "../child-start.js";
import { setPending } from "../child-slots.js";
import { finishStopped } from "../child-turns.js";
import { startTestWolf, type TestWolf } from "../../testing/test-wolf.js";
import { answerPaged, askCall } from "../../testing/test-ask-call.js";

const wolves: TestWolf[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const w of wolves.splice(0)) await w.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "subagents-caps-"));
  dirs.push(d);
  return d;
};

/** A child whose brief says `SLOW-x` waits for gate x (or its cancellation); any other child answers at once. */
function agents(gates: Record<string, Promise<void>> = {}) {
  const started: string[] = [];
  const step: FauxResponseStep = async (ctx, options) => {
    const system = JSON.stringify(ctx.messages.filter((m) => m.role === "system"));
    const child = system.includes("You are the sub-agent");
    const last = ctx.messages[ctx.messages.length - 1];
    const text =
      typeof last.content === "string"
        ? last.content
        : (last.content as Array<{ type: string; text?: string }>).map((b) => (b.type === "text" ? (b.text ?? "") : "")).join("");
    const tool = (name: string, args: Record<string, string>) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
    if (!child) {
      if (last.role === "toolResult") return fauxAssistantMessage(`ok:${last.toolName}`);
      const spawn = /^spawn\[(\w+)\]: (.*)$/s.exec(text);
      if (spawn) return tool("subagent", { agent: "tester", task: spawn[2], name: spawn[1] });
      const msg = /^message\[(\w+)\]: (.*)$/s.exec(text);
      if (msg) return tool("subagent_message", { name: msg[1], message: msg[2] });
      const stop = /^stop\[(\w+)\]$/.exec(text);
      if (stop) return tool("subagent_stop", { name: stop[1] });
      return fauxAssistantMessage("parent noted");
    }
    if (last.role === "toolResult") return fauxAssistantMessage("child finished");
    const first = /^(\S+)/.exec(text)?.[1] ?? text;
    started.push(first);
    const gate = /SLOW-(\w+)/.exec(text)?.[1];
    if (gate) {
      const signal = options?.signal;
      await Promise.race([gates[gate], new Promise<void>((r) => signal?.addEventListener("abort", () => r()))]);
      if (signal?.aborted) return fauxAssistantMessage("", { stopReason: "aborted" });
    }
    return fauxAssistantMessage(`DONE(${first})`);
  };
  return { step, started };
}
const gate = () => {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
};

async function boot(
  a: { step: FauxResponseStep },
  o: { yaml?: string; env?: Record<string, string>; name?: string; root?: string; slots?: string } = {},
): Promise<TestWolf> {
  const w = await startTestWolf({
    script: Array.from({ length: 60 }, () => a.step),
    ...(o.name ? { name: o.name } : {}),
    ...(o.root ? { root: o.root } : {}),
    yaml: o.yaml ?? "",
    env: { WOLFPACK_SUBAGENT_SLOT_POLL_MS: "50", ...(o.slots ? { WOLFPACK_SUBAGENT_SLOTS: o.slots } : {}), ...(o.env ?? {}) },
  });
  const dir = join(w.root, "agent", "agents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "tester.md"),
    "---\nname: tester\ndescription: A scripted test agent\nmodel: fast\ntools: read, grep\n---\n\nYou are a test agent.\n",
  );
  wolves.push(w);
  return w;
}

const say = async (w: TestWolf, text: string) => {
  await w.client.submit(w.home, text, { whenBusy: "reject" });
  for await (const _ of w.client.watchTurn(w.home));
};
const kids = (w: TestWolf) => w.client.listChildren!(w.home);
const byName = async (w: TestWolf) => Object.fromEntries((await kids(w)).map((c) => [c.title, c])) as Record<string, AnyThreadSummary>;
const view = async (w: TestWolf) =>
  Object.entries(await byName(w))
    .map(([n, c]) => `${n}:${c.state}${c.queuePosition ? `#${c.queuePosition}` : ""}`)
    .sort();
const settled = (w: TestWolf, expected: string[]) => vi.waitFor(async () => expect(await view(w)).toEqual([...expected].sort()), { timeout: 8000 });
const parentIdle = (w: TestWolf) => vi.waitFor(async () => expect((await w.client.getThread(w.home)).busy).toBe(false), { timeout: 8000 });
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid!;
const slotFiles = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : []);

describe("caps as settings", () => {
  it("the wolf settings read shows the per-wolf and per-host caps read-only (not an editable key)", async () => {
    const w = await boot(agents(), { yaml: "subagents:\n  maxRunning: 2\n", env: { WOLFPACK_SUBAGENT_HOST_MAX: "5" }, slots: tmp() });
    const v = await w.client.v1.wolves.settingsView({ path: { name: w.home.split("/")[0] } });
    expect(v.subagentCaps).toEqual({ perWolf: 2, perHost: 5 });
    expect(v.editable).not.toContain("subagentCaps");
  });
});

describe("per-wolf cap", () => {
  it("runs 2, queues the rest in FIFO order with positions, and starts them as slots free", async () => {
    const g = { a: gate(), b: gate(), c: gate(), d: gate() };
    const ag = agents({ a: g.a.p, b: g.b.p, c: g.c.p, d: g.d.p });
    const w = await boot(ag, { yaml: "subagents:\n  maxRunning: 2\n", slots: tmp() });
    const seen: WolfEvent[] = [];
    const stop = new AbortController();
    void (async () => {
      for await (const ev of w.client.v1.wolves.activity({ path: { name: "testwolf" } }, { signal: stop.signal })) seen.push(ev);
    })().catch(() => {});

    for (const n of ["a", "b", "c", "d"]) {
      await say(w, `spawn[${n}]: SLOW-${n}`);
      await parentIdle(w);
    }
    await settled(w, ["a:running", "b:running", "c:queued#1", "d:queued#2"]);
    expect(ag.started).toEqual(["SLOW-a", "SLOW-b"]); // the queued ones were not started

    // the queued child's thread is there, with the brief not yet sent
    const c = (await byName(w)).c;
    expect((await w.client.getThread(c.id)).messages).toEqual([]);

    g.a.open(); // a frees its slot: c (first in) starts, d moves up
    await settled(w, ["a:done", "b:running", "c:running", "d:queued#1"]);
    expect(ag.started).toEqual(["SLOW-a", "SLOW-b", "SLOW-c"]);
    g.b.open();
    await settled(w, ["a:done", "b:done", "c:running", "d:running"]);
    expect(ag.started).toEqual(["SLOW-a", "SLOW-b", "SLOW-c", "SLOW-d"]);
    g.c.open();
    g.d.open();
    await settled(w, ["a:done", "b:done", "c:done", "d:done"]);

    stop.abort();
    const updates = seen.filter((e): e is Extract<WolfEvent, { type: "thread-updated" }> => e.type === "thread-updated").map((e) => e.thread);
    const positions = (title: string) =>
      updates
        .filter((t) => t.title === title && t.state === "queued")
        .map((t) => t.queuePosition)
        .filter((p, i, all) => p !== all[i - 1]);
    expect(positions("c")).toEqual([1]);
    expect(positions("d")).toEqual([2, 1]); // updated as the queue moved
    // each delivered its result to the parent
    await vi.waitFor(async () => expect((await w.client.getThread(w.home)).messages.filter((m) => m.text.includes("completed")).length).toBe(4), {
      timeout: 8000,
    });
  });

  it("the default is 3 per wolf", async () => {
    const g = gate();
    const w = await boot(agents({ a: g.p, b: g.p, c: g.p, d: g.p }), { slots: tmp() });
    for (const n of ["a", "b", "c", "d"]) {
      await say(w, `spawn[${n}]: SLOW-${n}`);
      await parentIdle(w);
    }
    await settled(w, ["a:running", "b:running", "c:running", "d:queued#1"]);
    g.open();
  });

  it("a finished child's slot is free again, a stop frees one, and a stopped queued child leaves the queue", async () => {
    const g = { a: gate(), b: gate(), c: gate() };
    const ag = agents({ a: g.a.p, b: g.b.p, c: g.c.p });
    const w = await boot(ag, { yaml: "subagents:\n  maxRunning: 1\n", slots: tmp() });
    for (const n of ["a", "b", "c"]) {
      await say(w, `spawn[${n}]: SLOW-${n}`);
      await parentIdle(w);
    }
    await settled(w, ["a:running", "b:queued#1", "c:queued#2"]);
    await say(w, "stop[b]"); // a queued child is stopped: c moves up
    await parentIdle(w);
    await settled(w, ["a:running", "b:stopped", "c:queued#1"]);
    await say(w, "stop[a]"); // stopping the runner starts c
    await settled(w, ["a:stopped", "b:stopped", "c:running"]);
    expect(ag.started).toEqual(["SLOW-a", "SLOW-c"]);
    g.c.open();
    await settled(w, ["a:stopped", "b:stopped", "c:done"]);
  });

  it("a message to a queued child waits with it; a resume of a finished child queues when the wolf is full", async () => {
    const g = { a: gate(), b: gate() };
    const ag = agents({ a: g.a.p, b: g.b.p });
    const w = await boot(ag, { yaml: "subagents:\n  maxRunning: 1\n", slots: tmp() });
    await say(w, "spawn[a]: quick");
    await vi.waitFor(async () => expect(await view(w)).toEqual(["a:done"]), { timeout: 8000 });
    await say(w, "spawn[b]: SLOW-b");
    await parentIdle(w);
    await settled(w, ["a:done", "b:running"]);
    await say(w, "message[a]: again"); // a resumes: no slot, so it queues
    await parentIdle(w);
    await settled(w, ["a:queued#1", "b:running"]);
    g.b.open();
    await settled(w, ["a:done", "b:done"]);
    expect(ag.started).toEqual(["quick", "SLOW-b", "again"]);
  });
});

describe("the owner's own message to a child, over the wire", () => {
  it("a message to a queued child is submitted with its brief when its slot comes", async () => {
    const g = { a: gate(), b: gate() };
    const ag = agents({ a: g.a.p, b: g.b.p });
    const w = await boot(ag, { yaml: "subagents:\n  maxRunning: 1\n", slots: tmp() });
    for (const n of ["a", "b"]) {
      await say(w, `spawn[${n}]: SLOW-${n}`);
      await parentIdle(w);
    }
    await settled(w, ["a:running", "b:queued#1"]);
    const b = (await byName(w)).b!;
    expect((await w.client.submit(b.id, "from the owner", { whenBusy: "followUp" })).disposition).toBe("queued");
    await settled(w, ["a:running", "b:queued#1"]);
    g.a.open();
    await settled(w, ["a:done", "b:running"]);
    g.b.open();
    await settled(w, ["a:done", "b:done"]);
    expect(ag.started).toEqual(["SLOW-a", "SLOW-b"]); // the owner's text went in behind the brief, not as its own run
  });
});

describe("per-host cap", () => {
  it("two wolves share the host cap through the slot dir; a slot freed in one starts the other's queued child", async () => {
    const slots = tmp();
    const ga = { a1: gate(), a2: gate() };
    const gb = { b1: gate() };
    const wa = await boot(agents({ a1: ga.a1.p, a2: ga.a2.p }), { name: "wolfa", slots, env: { WOLFPACK_SUBAGENT_HOST_MAX: "2" } });
    const bAgents = agents({ b1: gb.b1.p });
    const wb = await boot(bAgents, { name: "wolfb", slots, env: { WOLFPACK_SUBAGENT_HOST_MAX: "2" } });
    for (const n of ["a1", "a2"]) {
      await say(wa, `spawn[${n}]: SLOW-${n}`);
      await parentIdle(wa);
    }
    await settled(wa, ["a1:running", "a2:running"]);
    expect(slotFiles(slots).sort()).toEqual(
      [
        "wolfa~" + (await byName(wa)).a1.id.replace(/[^A-Za-z0-9_-]/g, "_") + ".json",
        "wolfa~" + (await byName(wa)).a2.id.replace(/[^A-Za-z0-9_-]/g, "_") + ".json",
      ].sort(),
    );

    await say(wb, "spawn[b1]: SLOW-b1"); // wolf b is far under its own cap (3) but the host is full
    await parentIdle(wb);
    await settled(wb, ["b1:queued#1"]);
    expect(bAgents.started).toEqual([]);

    ga.a1.open(); // wolf a gives a host slot back
    await settled(wb, ["b1:running"]);
    expect(bAgents.started).toEqual(["SLOW-b1"]);
    gb.b1.open();
    ga.a2.open();
    await settled(wb, ["b1:done"]);
    await settled(wa, ["a1:done", "a2:done"]);
    await vi.waitFor(() => expect(slotFiles(slots)).toEqual([]), { timeout: 8000 }); // every slot given back
  });
});

describe("restart", () => {
  it("a queued child survives a restart, keeps its place and starts once a slot is free; the running one still reports", async () => {
    const root = tmp();
    const slots = tmp();
    const yaml = "subagents:\n  maxRunning: 1\n";
    const first = gate();
    const w1 = await boot(agents({ a: first.p, b: first.p, c: first.p }), { root, yaml, slots });
    for (const n of ["a", "b", "c"]) {
      await say(w1, `spawn[${n}]: SLOW-${n}`);
      await parentIdle(w1);
    }
    await settled(w1, ["a:running", "b:queued#1", "c:queued#2"]);
    await w1.stop();
    wolves.length = 0;
    expect(slotFiles(slots)).toEqual([]); // a clean shutdown gives the slots back

    const open = gate();
    open.open();
    const ag2 = agents({ a: open.p, b: open.p, c: open.p });
    const w2 = await boot(ag2, { root, yaml, slots });
    await settled(w2, ["a:done", "b:done", "c:done"]);
    expect(ag2.started).toEqual(["SLOW-a", "SLOW-b", "SLOW-c"]); // the queue kept its order
    await vi.waitFor(async () => expect((await w2.client.getThread(w2.home)).messages.filter((m) => m.text.includes("completed")).length).toBe(3), {
      timeout: 8000,
    });
  });

  it("a restart holding the queue stays queued while the host is full, with its position", async () => {
    const root = tmp();
    const slots = tmp();
    const yaml = "subagents:\n  maxRunning: 1\n";
    const g = gate();
    const w1 = await boot(agents({ a: g.p, b: g.p }), { root, yaml, slots });
    for (const n of ["a", "b"]) {
      await say(w1, `spawn[${n}]: SLOW-${n}`);
      await parentIdle(w1);
    }
    await w1.stop();
    wolves.length = 0;
    // another wolfd on the host fills the whole host (cap 1)
    mkdirSync(slots, { recursive: true });
    writeFileSync(join(slots, "other~x.json"), JSON.stringify({ pid: process.pid, wolf: "other", child: "x" }));
    const h = gate();
    const ag = agents({ a: h.p, b: h.p });
    const w2 = await boot(ag, { root, yaml, slots, env: { WOLFPACK_SUBAGENT_HOST_MAX: "1" } });
    // a was running, so it still holds its slot (over the host cap); b waits
    await settled(w2, ["a:running", "b:queued#1"]);
    h.open();
    await settled(w2, ["a:done", "b:queued#1"]); // the other wolfd still fills the host
    rmSync(join(slots, "other~x.json"));
    await settled(w2, ["a:done", "b:done"]);
  });
});

describe("stale slots", () => {
  it("a slot whose wolfd died does not count and is swept", async () => {
    const slots = tmp();
    mkdirSync(slots, { recursive: true });
    writeFileSync(join(slots, "ghost~sub_1.json"), JSON.stringify({ pid: deadPid(), wolf: "ghost", child: "sub-1" }));
    writeFileSync(join(slots, "ghost~sub_2.json"), "{torn");
    const utimes = await import("node:fs");
    utimes.utimesSync(join(slots, "ghost~sub_2.json"), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    const g = gate();
    const w = await boot(agents({ a: g.p }), { slots, env: { WOLFPACK_SUBAGENT_HOST_MAX: "1" } });
    await say(w, "spawn[a]: SLOW-a");
    await parentIdle(w);
    await settled(w, ["a:running"]); // the host cap is 1 and a ghost "held" it
    expect(slotFiles(slots).some((f) => f.startsWith("ghost~"))).toBe(false);
    g.open();
    await settled(w, ["a:done"]);
  });

  it("a stale lock left by a dead process is broken", async () => {
    const slots = tmp();
    mkdirSync(join(slots, ".lock"), { recursive: true });
    const old = new Date(Date.now() - 60_000);
    (await import("node:fs")).utimesSync(join(slots, ".lock"), old, old);
    const w = await boot(agents(), { slots });
    await say(w, "spawn[a]: quick");
    await settled(w, ["a:done"]);
  });

  it("after a crash the wolf's own leftover slots are dropped at boot (one wolfd per wolf)", async () => {
    const root = tmp();
    const slots = tmp();
    const w1 = await boot(agents(), { root, slots, env: { WOLFPACK_SUBAGENT_HOST_MAX: "1" } });
    await w1.stop();
    wolves.length = 0;
    // its previous process died holding a slot (here the pid is still alive, as it is the test process)
    mkdirSync(slots, { recursive: true });
    writeFileSync(join(slots, "testwolf~sub_gone.json"), JSON.stringify({ pid: process.pid, pool: "closed-pool", wolf: "testwolf", child: "sub-gone" }));
    const w2 = await boot(agents(), { root, slots, env: { WOLFPACK_SUBAGENT_HOST_MAX: "1" } });
    await say(w2, "spawn[a]: quick");
    await settled(w2, ["a:done"]);
    expect(slotFiles(slots).some((f) => f.includes("sub_gone"))).toBe(false);
  });
});

const poolOf = (w: TestWolf) => (w.wolf.server as unknown as { subagents: { ctx: { pool: SlotPool } } }).subagents.ctx.pool;

describe("slot directory failures", () => {
  it("an unwritable slot dir does not crash wolfd: the child queues, then starts once the dir works", async () => {
    const base = tmp();
    const blocker = join(base, "blocker");
    writeFileSync(blocker, "a file where the directory should be");
    const g = gate();
    const w = await boot(agents({ a: g.p }), { slots: join(blocker, "slots") });
    await say(w, "spawn[a]: SLOW-a");
    await parentIdle(w);
    await settled(w, ["a:queued#1"]);
    await new Promise((r) => setTimeout(r, 200)); // several polls fail: still alive and queued
    await settled(w, ["a:queued#1"]);
    rmSync(blocker);
    await settled(w, ["a:running"]);
    g.open();
    await settled(w, ["a:done"]);
  });
});

describe("slot pool", () => {
  it("concurrent takers racing over a stale lock: exactly hostMax win", async () => {
    const dir = tmp();
    mkdirSync(join(dir, ".lock"));
    writeFileSync(join(dir, ".lock", "owner"), "9999999:dead:token");
    const old = new Date(Date.now() - 60_000);
    utimesSync(join(dir, ".lock"), old, old);
    const pools = Array.from({ length: 8 }, (_, i) => new SlotPool(dir, 3, `w${i}`));
    const got = await Promise.all(pools.map((p, i) => p.tryAcquire(`c${i}`)));
    expect(got.filter(Boolean)).toHaveLength(3);
    expect(slotFiles(dir)).toHaveLength(3);
    expect(readdirSync(dir).filter((f) => f.startsWith(".lock"))).toEqual([]); // lock and stale remnants gone
    pools.forEach((p) => p.close());
  });

  it("a slot whose pid now belongs to another process (start time differs) is stale", async () => {
    const dir = tmp();
    writeFileSync(join(dir, "old~c.json"), JSON.stringify({ pid: process.pid, start: "Mon Jan  1 00:00:00 1990", wolf: "old", child: "c" }));
    const p = new SlotPool(dir, 1, "me");
    expect(await p.tryAcquire("x")).toBe(true);
    expect(slotFiles(dir)).toEqual(["me~x.json"]);
    p.close();
  });

  it("two live wolfds with the same name: neither drops the other's slots", async () => {
    const slots = tmp();
    const g = gate();
    const a = await boot(agents({ a: g.p }), { name: "twin", slots, env: { WOLFPACK_SUBAGENT_HOST_MAX: "1" } });
    await say(a, "spawn[a]: SLOW-a");
    await settled(a, ["a:running"]);
    const b = await boot(agents(), { name: "twin", slots, env: { WOLFPACK_SUBAGENT_HOST_MAX: "1" } }); // boot runs dropOwn
    expect(slotFiles(slots)).toHaveLength(1); // a's slot survived b's boot
    await say(b, "spawn[b]: quick");
    await parentIdle(b);
    await settled(b, ["b:queued#1"]); // the host (cap 1) is still full
    g.open();
    await settled(b, ["b:done"]);
  });

  it("stop while its slot is being taken: the child stays stopped, never starts, and gives the slot back", async () => {
    const slots = tmp();
    const g = { a: gate(), b: gate() };
    const ag = agents({ a: g.a.p, b: g.b.p });
    const w = await boot(ag, { yaml: "subagents:\n  maxRunning: 1\n", slots });
    await say(w, "spawn[a]: SLOW-a");
    await say(w, "spawn[b]: SLOW-b");
    await parentIdle(w);
    await settled(w, ["a:running", "b:queued#1"]);
    const pool = poolOf(w);
    const orig = pool.tryAcquire.bind(pool);
    const latch = gate();
    pool.tryAcquire = async (id) => {
      await latch.p;
      return orig(id);
    };
    g.a.open();
    await settled(w, ["a:done", "b:queued#1"]);
    await say(w, "stop[b]");
    await settled(w, ["a:done", "b:stopped"]);
    latch.open();
    await new Promise((r) => setTimeout(r, 200));
    expect(ag.started).toEqual(["SLOW-a"]);
    expect(await view(w)).toEqual(["a:done", "b:stopped"]);
    expect(slotFiles(slots)).toEqual([]);
  });

  it("close while a slot is being acquired gives it back", async () => {
    const slots = tmp();
    const g = gate();
    const w = await boot(agents({ a: g.p, b: g.p }), { yaml: "subagents:\n  maxRunning: 1\n", slots });
    await say(w, "spawn[a]: SLOW-a");
    await say(w, "spawn[b]: SLOW-b");
    await parentIdle(w);
    await settled(w, ["a:running", "b:queued#1"]);
    const pool = poolOf(w);
    const orig = pool.tryAcquire.bind(pool);
    const latch = gate();
    pool.tryAcquire = async (id) => {
      await latch.p;
      return orig(id);
    };
    g.open(); // a finishes: the pump starts taking b's slot, held at the latch
    await vi.waitFor(async () => expect(await view(w)).toContain("a:done"), { timeout: 8000 });
    await w.stop();
    wolves.length = 0;
    latch.open();
    await new Promise((r) => setTimeout(r, 200));
    expect(slotFiles(slots)).toEqual([]);
  });
});

describe("slot pool hardening", () => {
  it("a renamed-away lock with a fresh holder or no owner yet is put back, never deleted", async () => {
    const dir = tmp();
    const p = new SlotPool(dir, 3, "w");
    // an old-ish directory with NO owner file (a taker between mkdir and write): not deleted
    mkdirSync(join(dir, ".lock"));
    utimesSync(join(dir, ".lock"), new Date(Date.now() - 8_000), new Date(Date.now() - 8_000));
    (p as unknown as { breakStale(l: string): void }).breakStale(join(dir, ".lock"));
    expect(existsSync(join(dir, ".lock"))).toBe(true);
    // a fresh lock (new holder) is untouched
    rmSync(join(dir, ".lock"), { recursive: true });
    mkdirSync(join(dir, ".lock"));
    writeFileSync(join(dir, ".lock", "owner"), "new-holder");
    (p as unknown as { breakStale(l: string): void }).breakStale(join(dir, ".lock"));
    expect(readFileSync(join(dir, ".lock", "owner"), "utf8")).toBe("new-holder");
    p.close();
  });

  it("start times are read in the C locale and UTC, and cached", async () => {
    const dir = tmp();
    const p = new SlotPool(dir, 3, "w");
    expect(await p.tryAcquire("a")).toBe(true);
    const slot = JSON.parse(
      readFileSync(
        join(
          dir,
          readdirSync(dir).find((f) => f.endsWith(".json"))!,
        ),
        "utf8",
      ),
    ) as { start?: string };
    const ref = spawnSync("ps", ["-o", "lstart=", "-p", String(process.pid)], {
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
      encoding: "utf8",
    }).stdout.trim();
    expect(slot.start).toBe(ref);
    const t0 = Date.now();
    for (let i = 0; i < 50; i++) p.count();
    expect(Date.now() - t0).toBeLessThan(1500); // no ps per call
    p.close();
  });

  it("if the owner file cannot be written the lock directory is removed", async () => {
    const dir = tmp();
    const p = new SlotPool(dir, 3, "w");
    mkdirSync(dir, { recursive: true });
    const { chmodSync } = await import("node:fs");
    const orig = process.umask(0o577);
    try {
      expect(await p.tryAcquire("a")).toBe(false); // reported, not thrown
    } finally {
      process.umask(orig);
    }
    chmodSync(dir, 0o755);
    expect(existsSync(join(dir, ".lock"))).toBe(false);
    p.close();
  });
});

describe("stop during start", () => {
  it("a stop that lands while the turn is submitted: one stop entry, state stays stopped", async () => {
    const slots = tmp();
    const g = { a: gate(), b: gate() };
    const ag = agents({ a: g.a.p, b: g.b.p });
    const w = await boot(ag, { yaml: "subagents:\n  maxRunning: 1\n", slots });
    await say(w, "spawn[a]: SLOW-a");
    await say(w, "spawn[b]: SLOW-b");
    await parentIdle(w);
    await settled(w, ["a:running", "b:queued#1"]);
    const b = (await byName(w)).b;
    const mgr = w.wolf.server as unknown as {
      registry: { childSet: { records: Array<{ id: string; state: string; stopping?: string }> } };
      subagents: { ctx: ChildCtx };
    };
    const ctx = mgr.subagents.ctx;
    const rec = mgr.registry.childSet.records.find((r) => r.id === b.id)!;
    // stopped in the window right after the submit, while the turn is running
    const thread = mgr.subagents.ctx.port.thread(b.id) as { isRunning: boolean };
    g.a.open();
    await vi.waitFor(() => expect(thread.isRunning).toBe(true), { timeout: 8000 });
    rec.state = "stopped";
    finishStopped(ctx, rec as never, "parent");
    await cancelIfStopped(ctx, rec as never, thread as never);
    await new Promise((r) => setTimeout(r, 300));
    expect(await view(w)).toEqual(["a:done", "b:stopped"]);
    const ledger = await w.client.getLedger!(b.id);
    expect(ledger.filter((e) => e.kind === "stop")).toHaveLength(1);
  });
});

describe("/<skill> to a child", () => {
  /** The scripted agents, recording what each child model request was given by its user messages. */
  function recording(gates: Record<string, Promise<void>> = {}) {
    const a = agents(gates);
    const given: string[] = [];
    const step: FauxResponseStep = async (ctx, options, ...rest) => {
      const child = JSON.stringify(ctx.messages.filter((m) => m.role === "system")).includes("You are the sub-agent");
      if (child) given.push(JSON.stringify(ctx.messages.filter((m) => m.role === "user")));
      const last = ctx.messages[ctx.messages.length - 1];
      if (child && last.role === "user" && JSON.stringify(last.content).includes("PLEASE-ASK"))
        return fauxAssistantMessage(askCall({ question: "Which?" }), { stopReason: "toolUse" });
      return (a.step as Extract<FauxResponseStep, Function>)(ctx, options, ...rest);
    };
    return { step, started: a.started, given };
  }
  const seedSkill = (w: TestWolf, id: string, body: string) => {
    const dir = join(w.wolf.config.den!, "skills", id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), `---\ndescription: d\n---\n${body}\n`);
  };
  const childTexts = async (w: TestWolf, name: string) =>
    (await w.client.getThread((await byName(w))[name].id)).messages.filter((m) => m.role === "user").map((m) => m.text);

  it("expands the owner's message to a running child", async () => {
    const g = gate();
    const ag = recording({ a: g.p });
    const w = await boot(ag, { slots: tmp() });
    seedSkill(w, "tidy", "TIDY-BODY");
    await say(w, "spawn[a]: SLOW-a");
    await settled(w, ["a:running"]);
    await w.client.submit((await byName(w)).a.id, "/tidy now", { whenBusy: "steer" });
    g.open();
    await vi.waitFor(() => expect(ag.given.join()).toContain("TIDY-BODY"), { timeout: 8000 });
    await settled(w, ["a:done"]);
    expect((await childTexts(w, "a")).at(-1)).toBe("/tidy now");
  });

  it("expands the owner's message to a waiting child at delivery, across a restart, and never the parent's", async () => {
    const root = tmp();
    const slots = tmp();
    const yaml = "subagents:\n  maxRunning: 1\n";
    const g = gate();
    const w1 = await boot(recording({ a: g.p }), { root, yaml, slots });
    seedSkill(w1, "tidy", "TIDY-BODY");
    seedSkill(w1, "other", "PARENT-BODY");
    await say(w1, "spawn[a]: SLOW-a");
    await parentIdle(w1);
    await say(w1, "spawn[b]: quick");
    await parentIdle(w1);
    await settled(w1, ["a:running", "b:queued#1"]);
    await say(w1, "message[b]: /other");
    await parentIdle(w1);
    await w1.client.submit((await byName(w1)).b.id, "/tidy please", { whenBusy: "reject" });
    const den = w1.wolf.config.den!;
    await w1.stop();
    wolves.length = 0;
    // What an older wolfd reads after a rollback: `pending` stays a list of plain strings.
    const saved = join(den, "wolfd", "child-threads.json");
    const file = readFileSync(saved, "utf8");
    expect(file.replace(/\s/g, "")).toContain('"pending":["/other","/tidyplease"]');

    const open = gate();
    open.open();
    const ag = recording({ a: open.p });
    const w2 = await boot(ag, { root, yaml, slots });
    await settled(w2, ["a:done", "b:done"]);
    const given = ag.given.find((t) => t.includes("quick"))!;
    expect(given).toContain("TIDY-BODY");
    expect(given).not.toContain("PARENT-BODY");
    expect((await childTexts(w2, "b"))[0]).toBe("quick\n\n/other\n\n/tidy please");
  });

  it("delivers a waiting message as not the owner's when the record of who typed it does not match", async () => {
    const root = tmp();
    const slots = tmp();
    const yaml = "subagents:\n  maxRunning: 1\n";
    const g = gate();
    const w1 = await boot(recording({ a: g.p }), { root, yaml, slots });
    seedSkill(w1, "tidy", "TIDY-BODY");
    await say(w1, "spawn[a]: SLOW-a");
    await parentIdle(w1);
    await say(w1, "spawn[b]: quick");
    await parentIdle(w1);
    await settled(w1, ["a:running", "b:queued#1"]);
    await w1.client.submit((await byName(w1)).b.id, "/tidy please", { whenBusy: "reject" });
    const den = w1.wolf.config.den!;
    await w1.stop();
    wolves.length = 0;
    // As an older wolfd would leave it: the list changed, the record of who typed did not.
    const saved = join(den, "wolfd", "child-threads.json");
    writeFileSync(saved, readFileSync(saved, "utf8").replace(/("pending":\s*\[\s*)/, '$1"/tidy first",'));

    const open = gate();
    open.open();
    const ag = recording({ a: open.p });
    const w2 = await boot(ag, { root, yaml, slots });
    await settled(w2, ["a:done", "b:done"]);
    expect((await childTexts(w2, "b"))[0]).toBe("quick\n\n/tidy first\n\n/tidy please");
    expect(ag.given.join()).not.toContain("TIDY-BODY");
  });

  const childRec = (w: TestWolf, id: string) =>
    (
      w.wolf.server as unknown as { registry: { childSet: { records: Array<{ id: string; state: string; pending?: string[] }> } } }
    ).registry.childSet.records.find((r) => r.id === id)!;
  const childThread = (w: TestWolf, id: string) => (w.wolf.server as unknown as { subagents: { ctx: ChildCtx } }).subagents.ctx.port.thread(id)!;
  const noticesOf = (w: TestWolf, id: string) => {
    const notices: string[] = [];
    childThread(w, id).observe((e) => {
      if (e.type === "error" && e.message.startsWith("Not re-sent")) notices.push(e.message);
    });
    return notices;
  };

  /** Child `a` runs, with the owner's `/tidy later` and the parent's message queued in it. */
  const queuedInRunningChild = async (w: TestWolf) => {
    await say(w, "spawn[a]: SLOW-a");
    await parentIdle(w);
    await settled(w, ["a:running"]);
    const id = (await byName(w)).a.id;
    await w.client.submit(id, "/tidy later", { whenBusy: "followUp" });
    await say(w, "message[a]: parent-says");
    await parentIdle(w);
    return { id, notices: noticesOf(w, id) };
  };

  const owner = (w: TestWolf) =>
    (w.wolf.server as unknown as { subagents: { submitFromOwner(id: string, text: string, whenBusy: "followUp"): Promise<unknown> } }).subagents;

  it("delivers a kept message once when two sends race into the ended child", async () => {
    const w = await boot(recording({ a: gate().p }));
    const { id, notices } = await queuedInRunningChild(w);
    await w.client.v1.threads.abort({ path: { id } });
    await vi.waitFor(() => expect(notices).toHaveLength(1), { timeout: 8000 });

    const thread = childThread(w, id);
    const submit = thread.submit.bind(thread);
    const landing = gate();
    const inputs: string[] = [];
    vi.spyOn(thread, "submit").mockImplementation(async (...args) => {
      inputs.push(args[0]);
      if (inputs.length === 1) await landing.p;
      return submit(...args);
    });
    const sends = [owner(w).submitFromOwner(id, "one", "followUp"), owner(w).submitFromOwner(id, "two", "followUp")];
    await vi.waitFor(() => expect(inputs.length).toBeGreaterThan(0));
    expect(childRec(w, id).pending).toEqual(["/tidy later"]); // still on the record for a crash
    landing.open();
    await Promise.all(sends);
    expect(inputs).toEqual(["/tidy later\n\none", "two"]);
    expect(childRec(w, id).pending).toBeUndefined();
  });

  it("keeps, and does not send, a message that waited behind another one when the owner stops the child", async () => {
    const hold = gate();
    const ag = recording({ a: hold.p });
    const w = await boot(ag);
    const { id, notices } = await queuedInRunningChild(w);
    await w.client.v1.threads.abort({ path: { id } });
    await vi.waitFor(() => expect(notices).toHaveLength(1), { timeout: 8000 });

    const thread = childThread(w, id);
    const submit = thread.submit.bind(thread);
    const ack = gate();
    const inputs: string[] = [];
    vi.spyOn(thread, "submit").mockImplementation(async (...args) => {
      inputs.push(args[0]);
      const r = await submit(...args);
      if (inputs.length === 1) await ack.p;
      return r;
    });
    const sends = [owner(w).submitFromOwner(id, "SLOW-a one", "followUp"), owner(w).submitFromOwner(id, "two", "followUp")];
    await vi.waitFor(() => expect(childRec(w, id).state).toBe("running"), { timeout: 8000 });
    await w.client.v1.threads.abort({ path: { id } });
    await vi.waitFor(() => expect(childRec(w, id).state).toBe("stopped"), { timeout: 8000 });
    ack.open();
    await Promise.all(sends);
    expect(inputs).toEqual(["/tidy later\n\nSLOW-a one"]);
    expect(childRec(w, id)).toMatchObject({ state: "stopped", pending: ["two"] });
    expect(notices.at(-1)).toMatch(/sub-agent was stopped\. Kept, and delivered if it is resumed: "two"/);
  });

  it("says a message sent while a queued resume was landing is kept, when the turn ends first", async () => {
    const yaml = "subagents:\n  maxRunning: 1\n";
    const b = gate();
    const w = await boot(recording({ b: b.p }), { yaml });
    await say(w, "spawn[a]: quick");
    await settled(w, ["a:done"]);
    await parentIdle(w);
    await say(w, "spawn[b]: SLOW-b");
    await parentIdle(w);
    await say(w, "message[a]: more");
    await parentIdle(w);
    await settled(w, ["a:queued#1", "b:running"]);
    const id = (await byName(w)).a.id;
    const notices = noticesOf(w, id);

    const thread = childThread(w, id);
    const submit = thread.submit.bind(thread);
    const go = gate();
    const ack = gate();
    let called = false;
    vi.spyOn(thread, "submit").mockImplementationOnce(async (...args) => {
      called = true;
      await go.p;
      const r = await submit(...args);
      await ack.p;
      return r;
    });
    b.open();
    await vi.waitFor(() => expect(called).toBe(true), { timeout: 8000 });
    await owner(w).submitFromOwner(id, "late words", "followUp");
    go.open();
    await vi.waitFor(() => expect(childRec(w, id).state).toBe("done"), { timeout: 8000 });
    ack.open();
    await vi.waitFor(() => expect(notices).toEqual([expect.stringMatching(/Kept, and delivered if it is resumed: "late words"/)]), { timeout: 8000 });
    expect(childRec(w, id).pending).toEqual(["late words"]);
  });

  it("keeps the owner's queued message when the child is stopped, across a failed resume and a restart, and delivers it once", async () => {
    const root = tmp();
    const slots = tmp();
    const w1 = await boot(recording({ a: gate().p }), { root, slots });
    seedSkill(w1, "tidy", "TIDY-BODY");
    const { id, notices } = await queuedInRunningChild(w1);
    await w1.client.v1.threads.abort({ path: { id } });
    await vi.waitFor(() => expect(notices).toEqual([expect.stringMatching(/sub-agent was stopped\. Kept.*resumed.*\/tidy later/)]), { timeout: 8000 });
    expect(childRec(w1, id)).toMatchObject({ state: "stopped", pending: ["/tidy later"] });

    vi.spyOn(childThread(w1, id), "submit").mockRejectedValueOnce(new Error("engine down"));
    await expect(w1.client.submit(id, "lost", { whenBusy: "followUp" })).rejects.toThrow();
    expect(childRec(w1, id).pending).toEqual(["/tidy later"]);
    await w1.stop();
    wolves.length = 0;

    const ag = recording();
    const w2 = await boot(ag, { root, slots });
    await say(w2, "message[a]: carry-on");
    await settled(w2, ["a:done"]);
    expect((await childTexts(w2, "a")).at(-1)).toBe("/tidy later\n\ncarry-on");
    expect(ag.given.at(-1)).toContain("TIDY-BODY");
    expect(childRec(w2, id).pending).toBeUndefined();
    await say(w2, "message[a]: again");
    await settled(w2, ["a:done"]);
    await vi.waitFor(async () => expect((await childTexts(w2, "a")).at(-1)).toBe("again"), { timeout: 8000 });
  });

  it("puts a kept message ahead of the message of a resume that has to queue", async () => {
    const b = gate();
    const w = await boot(recording({ a: gate().p, b: b.p }), { yaml: "subagents:\n  maxRunning: 1\n", slots: tmp() });
    const { id, notices } = await queuedInRunningChild(w);
    await w.client.v1.threads.abort({ path: { id } });
    await vi.waitFor(() => expect(notices).toHaveLength(1), { timeout: 8000 });
    await say(w, "spawn[b]: SLOW-b");
    await parentIdle(w);
    await say(w, "message[a]: again");
    await parentIdle(w);
    await settled(w, ["a:queued#1", "b:running"]);
    expect(childRec(w, id).pending).toEqual(["/tidy later", "again"]);
    b.open();
    await settled(w, ["a:done", "b:done"]);
    expect((await childTexts(w, "a")).at(-1)).toBe("/tidy later\n\nagain");
  });

  it("keeps the owner's queued message when the child fails, and says it failed", async () => {
    const w = await boot(recording({ a: gate().p }), { slots: tmp() });
    const { id, notices } = await queuedInRunningChild(w);
    await childThread(w, id).abort(); // an abort nobody asked for
    await vi.waitFor(() => expect(notices).toEqual([expect.stringContaining("sub-agent failed. Kept")]), { timeout: 8000 });
    expect(childRec(w, id)).toMatchObject({ state: "failed", pending: ["/tidy later"] });
  });

  it("expands the owner's message that resumes a finished child from the queue", async () => {
    const g = gate();
    const ag = recording({ b: g.p });
    const w = await boot(ag, { yaml: "subagents:\n  maxRunning: 1\n", slots: tmp() });
    seedSkill(w, "tidy", "TIDY-BODY");
    await say(w, "spawn[a]: quick");
    await settled(w, ["a:done"]);
    await say(w, "spawn[b]: SLOW-b");
    await parentIdle(w);
    await w.client.submit((await byName(w)).a.id, "/tidy again", { whenBusy: "followUp" });
    await settled(w, ["a:queued#1", "b:running"]);
    g.open();
    await settled(w, ["a:done", "b:done"]);
    expect(ag.given.at(-1)).toContain("TIDY-BODY");
    expect((await childTexts(w, "a")).at(-1)).toBe("/tidy again");
  });

  it("expands only the owner's entries of the messages flushed to a child together", async () => {
    const g = gate();
    const ag = recording({ a: g.p });
    const w = await boot(ag, { slots: tmp() });
    seedSkill(w, "tidy", "TIDY-BODY");
    seedSkill(w, "other", "PARENT-BODY");
    await say(w, "spawn[a]: SLOW-a");
    await parentIdle(w);
    await settled(w, ["a:running"]);
    const id = (await byName(w)).a.id;
    const mgr = w.wolf.server as unknown as { registry: { childSet: { records: Array<{ id: string }> } }; subagents: { ctx: ChildCtx } };
    const ctx = mgr.subagents.ctx;
    const rec = mgr.registry.childSet.records.find((r) => r.id === id) as Parameters<typeof flushPending>[1];
    setPending(rec, [
      { text: "/other", owner: false },
      { text: "/tidy", owner: true },
    ]);
    await flushPending(ctx, rec, ctx.port.thread(id)!);
    g.open();
    await settled(w, ["a:done"]);
    expect(ag.given.at(-1)).toContain("TIDY-BODY");
    expect(ag.given.at(-1)).not.toContain("PARENT-BODY");
    expect((await childTexts(w, "a")).at(-1)).toBe("/other\n\n/tidy");
  });

  it("a message held behind an open question keeps what the owner typed", async () => {
    const ag = recording();
    const given: string[] = [];
    const step: FauxResponseStep = async (ctx, ...rest) => {
      given.push(JSON.stringify(ctx.messages.filter((m) => m.role === "user")));
      const last = ctx.messages[ctx.messages.length - 1];
      if (last.role === "user" && JSON.stringify(last.content).includes("PLEASE-ASK"))
        return fauxAssistantMessage(askCall({ question: "Which?" }), { stopReason: "toolUse" });
      return (ag.step as Extract<FauxResponseStep, Function>)(ctx, ...rest);
    };
    const w = await boot({ step }, { slots: tmp() });
    seedSkill(w, "tidy", "TIDY-BODY");
    await say(w, "PLEASE-ASK");
    await vi.waitFor(async () => expect((await w.client.getThread(w.home)).pendingCards).toHaveLength(1), { timeout: 8000 });
    await parentIdle(w);
    const home = (w.wolf.server as unknown as { threads: Map<string, ThreadRuntime> }).threads.get(w.home)!;
    expect((await home.submit("folder note\n\n/tidy", "followUp", [], { origin: "system", typed: ["/tidy"] })).disposition).toBe("held");
    const card = (await w.client.getThread(w.home)).pendingCards![0]!;
    await answerPaged(w.client, w.home, card.callId, { answer: { value: "yes" } });
    await vi.waitFor(() => expect(given.join()).toContain("TIDY-BODY"), { timeout: 8000 });
  });

  it("the parent's reply to a child's question invokes nothing", async () => {
    const ag = recording();
    const w = await boot(ag, { slots: tmp() });
    seedSkill(w, "tidy", "TIDY-BODY");
    await say(w, "spawn[a]: PLEASE-ASK");
    await vi.waitFor(async () => expect((await w.client.getThread((await byName(w)).a.id)).pendingCards).toHaveLength(1), { timeout: 8000 });
    await parentIdle(w);
    await say(w, "message[a]: /tidy");
    await vi.waitFor(() => expect(ag.given.join()).toContain('/tidy"'), { timeout: 8000 });
    expect(ag.given.join()).not.toContain("TIDY-BODY");
  });
  it("stopping a child never restarts it with the parent's queued /<skill>", async () => {
    const g = gate();
    const ag = recording({ a: g.p });
    const w = await boot(ag, { slots: tmp() });
    seedSkill(w, "tidy", "TIDY-BODY");
    await say(w, "spawn[a]: SLOW-a");
    await parentIdle(w);
    await settled(w, ["a:running"]);
    await say(w, "message[a]: /tidy");
    await parentIdle(w);
    await say(w, "stop[a]");
    await parentIdle(w);
    await new Promise((r) => setTimeout(r, 500));
    expect(await view(w)).toEqual(["a:stopped"]);
    expect(ag.given.join()).not.toContain("TIDY-BODY");
    expect(ag.given).toHaveLength(1);
  });
});
