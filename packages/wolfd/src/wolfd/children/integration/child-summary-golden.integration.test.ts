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
import { startTestWolf, type TestWolf } from "../../testing/test-wolf.js";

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
      if (spawn) return tool("subagent", { agent: "tester", task: spawn[2], name: spawn[1], cwd: "/" });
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

/** Timestamps vary per run: check each parses, then pin the key as a placeholder so the rest is compared as literal JSON. */
function pinned(t: AnyThreadSummary): Record<string, unknown> {
  const o: Record<string, unknown> = JSON.parse(JSON.stringify(t));
  for (const k of ["startedAt", "runStartedAt", "finishedAt", "turnStartedAt"]) {
    if (k in o) {
      expect(Date.parse(String(o[k]))).not.toBeNaN();
      o[k] = "<time>";
    }
  }
  o.id = "<id>";
  o.parentThreadId = o.parentThreadId === undefined ? undefined : "<parent>";
  return o;
}

describe("a child's summary on the wire", () => {
  it("is the same JSON through the thread list, the children route and a direct thread read, queued then running then done", async () => {
    const g = { a: gate(), b: gate() };
    const w = await boot(agents({ a: g.a.p, b: g.b.p }), { yaml: "subagents:\n  maxRunning: 1\n", slots: tmp() });
    for (const n of ["a", "b"]) {
      await say(w, `spawn[${n}]: SLOW-${n}`);
      await parentIdle(w);
    }
    await settled(w, ["a:running", "b:queued#1"]);
    const views = async () => {
      const all = (await w.client.listThreads("testwolf", { all: true })).filter((t) => t.kind === "subagent");
      const children = await kids(w);
      const pick = (xs: AnyThreadSummary[]) => Object.fromEntries(xs.map((c) => [c.title, pinned(c)]));
      expect(pick(all)).toEqual(pick(children));
      return pick(children);
    };
    expect(await views()).toEqual(
      JSON.parse(
        `{"a":{"id":"<id>","wolf":"testwolf","kind":"subagent","title":"a","status":"busy","turnStartedAt":"<time>","parentThreadId":"<parent>","agent":"tester","state":"running","startedAt":"<time>","runStartedAt":"<time>","tokens":0},"b":{"id":"<id>","wolf":"testwolf","kind":"subagent","title":"b","status":"idle","parentThreadId":"<parent>","agent":"tester","state":"queued","queuePosition":1,"startedAt":"<time>","runStartedAt":"<time>","tokens":0}}`,
      ),
    );
    g.a.open();
    await settled(w, ["a:done", "b:running"]);
    expect(await views()).toEqual(
      JSON.parse(
        `{"a":{"id":"<id>","wolf":"testwolf","kind":"subagent","title":"a","status":"idle","parentThreadId":"<parent>","agent":"tester","state":"done","startedAt":"<time>","runStartedAt":"<time>","finishedAt":"<time>","tokens":1418},"b":{"id":"<id>","wolf":"testwolf","kind":"subagent","title":"b","status":"busy","turnStartedAt":"<time>","parentThreadId":"<parent>","agent":"tester","state":"running","startedAt":"<time>","runStartedAt":"<time>","tokens":0}}`,
      ),
    );
    g.b.open();
    await settled(w, ["a:done", "b:done"]);
  });

  it("a direct thread read agrees with the list when a queued child moves up", async () => {
    const g = { a: gate(), b: gate(), c: gate() };
    const w = await boot(agents({ a: g.a.p, b: g.b.p, c: g.c.p }), { yaml: "subagents:\n  maxRunning: 1\n", slots: tmp() });
    for (const n of ["a", "b", "c"]) {
      await say(w, `spawn[${n}]: SLOW-${n}`);
      await parentIdle(w);
    }
    await settled(w, ["a:running", "b:queued#1", "c:queued#2"]);
    const c = (await byName(w)).c;
    g.a.open();
    await settled(w, ["a:done", "b:running", "c:queued#1"]);
    expect((await w.client.getThread(c.id)).queuePosition).toBe(1);
    g.b.open();
    g.c.open();
    await settled(w, ["a:done", "b:done", "c:done"]);
  });
});
