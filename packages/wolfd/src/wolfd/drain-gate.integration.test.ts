// wolfpack-test: no-cache
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { restartRig, until, type ModelCall, type Reply, type RestartRig } from "./testing/restart-rig.js";

const ENTRY = fileURLToPath(new URL("../../dist/wolfd/testing/drain-wolfd.js", import.meta.url));
const INTERRUPTED = "was interrupted";

let rig: RestartRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

async function boot(script: (call: ModelCall, restarted: boolean) => Reply, yaml = "", env: Record<string, string> = {}): Promise<RestartRig> {
  rig = await restartRig(script, yaml, ENTRY, env);
  return rig;
}

const file = (r: RestartRig, name: string) => join(r.cwd, name);
const lines = (r: RestartRig, name: string) => (existsSync(file(r, name)) ? readFileSync(file(r, name), "utf8").split("\n").filter(Boolean) : []);
const DRAIN = "/v1/wolves/w1/drain";
const drain = (r: RestartRig, method = "GET", body?: unknown) => r.api(method, DRAIN, body);
const drained = (r: RestartRig) => until("the drain to finish", async () => (await drain(r)).state === "drained");
const holdAll = (r: RestartRig) => drain(r, "PUT", { id: "d1", hold: "all", leaseSeconds: 60 });
const heldCalls = (r: RestartRig, count: number) => until(`${count} held`, async () => (await drain(r)).held === count);
const parked = (r: RestartRig, name: string) => until("the call to park", () => existsSync(file(r, `${name}.parked`)));
const openGate = (r: RestartRig, name: string) => writeFileSync(file(r, name), "");
const onceCommand = ": parked:go; echo ran >> ran; echo SECOND-RESULT";
const bash = (command: string) => ({ tool: "bash", input: { command } });

async function finished(r: RestartRig, id: string): Promise<string[]> {
  const t = await until("the last reply", async () => {
    const now = await r.thread(id);
    return !now.busy && now.messages.at(-1)?.role === "assistant" && now.messages.at(-1).text && now;
  });
  return t.messages.map((m: { text: string }) => m.text);
}

describe.each(["clean", "kill"] as const)("calls held by a drain across a %s stop (real process)", { timeout: 60_000 }, (how) => {
  async function restart(r: RestartRig) {
    const stop = await r.restart(how);
    if (how === "clean") expect(stop.code).toBe(0);
    else expect(stop.signal).toBe("SIGKILL");
  }

  it("runs a held tool call once after the restart and does not report it interrupted", async () => {
    const r = await boot((call) => (call.all.includes("tool_result") ? { text: "DONE" } : bash(onceCommand)));
    const home = await r.home();
    await r.submit(home, "GO");
    await parked(r, "go");
    await holdAll(r);
    openGate(r, "go");
    await heldCalls(r, 1);
    expect(lines(r, "ran")).toEqual([]);
    await restart(r);
    expect((await finished(r, home)).at(-1)).toBe("DONE");
    expect(lines(r, "ran")).toEqual(["ran"]);
    expect(r.calls).toHaveLength(2);
    expect(r.calls[1]!.last).toContain("SECOND-RESULT");
    expect(r.calls[1]!.all).not.toContain(INTERRUPTED);
  });

  it("keeps the finished result of one call and runs its held sibling once", async () => {
    const r = await boot((call) =>
      call.all.includes("tool_result") ? { text: "DONE" } : { tools: [bash(`${rig!.command}; echo FIRST-RESULT`), bash(onceCommand)] },
    );
    const home = await r.home();
    await r.submit(home, "GO");
    await until("the first command to start", () => r.marks().length);
    await parked(r, "go");
    await holdAll(r);
    openGate(r, "go");
    await heldCalls(r, 1);
    expect(await drain(r)).toMatchObject({ state: "waiting", waiting: [{ kind: "command", what: "bash" }] });
    r.finishCommand();
    await drained(r);
    await restart(r);
    expect((await finished(r, home)).at(-1)).toBe("DONE");
    expect(r.marks()).toEqual(["start", "end"]);
    expect(lines(r, "ran")).toEqual(["ran"]);
    expect(r.calls).toHaveLength(2);
    expect(r.calls[1]!.last).toContain("FIRST-RESULT");
    expect(r.calls[1]!.last).toContain("SECOND-RESULT");
    expect(r.calls[1]!.all).not.toContain(INTERRUPTED);
  });

  it("sends a held model call only after the restart, once", async () => {
    const r = await boot(() => ({ text: "DONE" }));
    const home = await r.home();
    await holdAll(r);
    await r.submit(home, "GO");
    await heldCalls(r, 1);
    expect(r.calls).toHaveLength(0);
    await restart(r);
    expect(await finished(r, home)).toEqual(["GO", "DONE"]);
    expect(r.calls.map((c) => c.restarted)).toEqual([true]);
  });

  it("holds a sub-agent's tool call and runs it once after the restart", async () => {
    const r = await boot((call) => {
      if (call.first.includes("CHILDWORK")) return call.all.includes("tool_result") ? { text: "CHILD-RESULT" } : bash(onceCommand);
      if (call.all.includes("CHILD-RESULT")) return { text: "GOT-IT" };
      return call.all.includes("tool_result") ? { text: "WAITING" } : { tool: "subagent", input: { agent: "worker", task: "CHILDWORK", cwd: rig!.cwd } };
    });
    const home = await r.home();
    await r.submit(home, "GO");
    await parked(r, "go");
    await finished(r, home);
    await holdAll(r);
    openGate(r, "go");
    await heldCalls(r, 1);
    expect(lines(r, "ran")).toEqual([]);
    await restart(r);
    await until("the sub-agent's result", async () => (await finished(r, home)).at(-1) === "GOT-IT");
    expect(lines(r, "ran")).toEqual(["ran"]);
    expect(r.calls.filter((c) => c.first.includes("CHILDWORK") && c.all.includes(INTERRUPTED))).toEqual([]);
  });
});

const post = (r: RestartRig, id: string, what: string, body: unknown = {}) => r.api("POST", `/v1/threads/${encodeURIComponent(id)}/${what}`, body);
const runLoop = (r: RestartRig, n = 1) => r.api("POST", "/v1/wolves/w1/loops/run", { workId: `work-demo-loop${n}`, runId: `run${n}`, whenBusy: "parallel" });
const childrenOf = async (r: RestartRig, id: string) => (await r.api("GET", `/v1/threads/${encodeURIComponent(id)}/children`)).items as any[];
const spawn = (name: string, task: string) => ({ tool: "subagent", input: { agent: "worker", name, task, cwd: rig!.cwd } });
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe("the drain route (real process)", { timeout: 60_000 }, () => {
  it("under `loops` refuses a new loop run while the running one and chats go on, and under `all` waits for the run to finish", async () => {
    const r = await boot((call) => {
      if (!call.all.includes("LOOPJOB")) return { text: "CHAT" };
      return call.all.includes("tool_result") ? { text: "SUMMARY: done" } : bash(rig!.command);
    });
    const home = await r.home();
    const { threadId } = await runLoop(r);
    await until("the loop's command", () => r.marks().length);
    await drain(r, "PUT", { id: "d1", hold: "loops", leaseSeconds: 60 });
    expect(await runLoop(r, 2)).toEqual({ status: "busy" });
    expect(await runLoop(r)).toEqual({ status: "already_running" });
    await r.submit(home, "HELLO");
    expect(await finished(r, home)).toEqual(["HELLO", "CHAT"]);
    const title = (await r.thread(threadId)).title;
    const status = await holdAll(r);
    expect(status.state).toBe("waiting");
    expect(status.waiting).toEqual(
      expect.arrayContaining([
        { kind: "command", what: "bash", title },
        { kind: "loop", title },
      ]),
    );
    expect(JSON.stringify(status)).not.toContain("release");
    r.finishCommand();
    await drained(r);
    expect(r.workPosts[0]!.body).toMatchObject({ status: "ok", summary: "done" });
    await drain(r, "PUT", { id: "d1", hold: "loops", leaseSeconds: 60 });
    expect(await runLoop(r)).toEqual({ status: "already_running" });
  });

  it("keeps a queued and a steered message sent during the drain and runs both after the restart", async () => {
    const r = await boot(() => ({ text: "DONE" }));
    const home = await r.home();
    await holdAll(r);
    await r.submit(home, "GO");
    await heldCalls(r, 1);
    await r.submit(home, "LATER", "followUp");
    await r.submit(home, "NOW", "steer");
    await r.restart("clean");
    await until("both messages to reach the model", () => r.calls.some((c) => c.all.includes("LATER") && c.all.includes("NOW")));
    await finished(r, home);
    expect(await drain(r)).toEqual({ draining: false });
  });

  it("lets the turn go on with no restart when the drain is cancelled by its own id", async () => {
    const r = await boot(() => ({ text: "DONE" }));
    const home = await r.home();
    await holdAll(r);
    await r.submit(home, "GO");
    await heldCalls(r, 1);
    expect(await drain(r, "DELETE", undefined)).toEqual({ draining: false });
    expect(await finished(r, home)).toEqual(["GO", "DONE"]);
    await holdAll(r);
    expect(await r.api("DELETE", `${DRAIN}?id=other`)).toMatchObject({ draining: true, id: "d1" });
  });

  it("lets the turn go on with no restart when the lease runs out", async () => {
    const r = await boot(() => ({ text: "DONE" }));
    const home = await r.home();
    await drain(r, "PUT", { id: "d1", hold: "all", leaseSeconds: 10 });
    await r.submit(home, "GO");
    await heldCalls(r, 1);
    expect(await finished(r, home)).toEqual(["GO", "DONE"]);
    expect(await drain(r)).toEqual({ draining: false });
  });

  it("does not abort a turn held longer than the stall timeout", async () => {
    const r = await boot(() => ({ text: "DONE" }), "", { WOLFPACK_STALL_TIMEOUT_MS: "1500" });
    const home = await r.home();
    await holdAll(r);
    await r.submit(home, "GO");
    await heldCalls(r, 1);
    await pause(3_500);
    expect((await drain(r)).held).toBe(1);
    await drain(r, "DELETE");
    expect(await finished(r, home)).toEqual(["GO", "DONE"]);
    expect(r.calls).toHaveLength(1);
  });

  it("stops a held turn when the owner presses Stop", async () => {
    const r = await boot(() => ({ text: "DONE" }));
    const home = await r.home();
    await holdAll(r);
    await r.submit(home, "GO");
    await heldCalls(r, 1);
    await post(r, home, "abort");
    await until("the turn to stop", async () => !(await r.thread(home)).busy);
    await drain(r, "DELETE");
    expect(r.calls).toHaveLength(0);
    expect((await drain(r, "PUT", { id: "d2", hold: "all", leaseSeconds: 60 })).held).toBe(0);
  });

  it("starts no queued sub-agent under `all`, and starts it once the drain is cancelled", async () => {
    const r = await boot((call) => {
      if (call.first.includes("FIRSTJOB") || call.first.includes("SECONDJOB")) return { hang: true };
      return call.all.includes("tool_result") ? { text: "WAITING" } : { tools: [spawn("one", "FIRSTJOB"), spawn("two", "SECONDJOB")] };
    }, "subagents:\n  maxRunning: 1\n");
    const home = await r.home();
    await r.submit(home, "GO");
    await finished(r, home);
    const all = await until("both sub-agents", async () => {
      const found = await childrenOf(r, home);
      return found.length === 2 ? found : undefined;
    });
    const running = all.find((c) => c.state === "running");
    const queued = all.find((c) => c.state === "queued");
    const states = async () => Object.fromEntries((await childrenOf(r, home)).map((c) => [c.title, c.state]));
    await holdAll(r);
    await post(r, running.id, "abort");
    await pause(3_000);
    expect(await states()).toMatchObject({ [queued.title]: "queued" });
    await drain(r, "DELETE");
    const job = queued.title === "one" ? "FIRSTJOB" : "SECONDJOB";
    await until("the queued sub-agent to start", () => r.calls.some((c) => c.first.includes(job)));
  });

  it.each([
    ["the wolf's", "subagents:\n  maxRunning: 1\n", 0],
    ["the host's", "", 5],
  ] as const)("starts a loop run's sub-agent while a held chat sub-agent fills %s limit", async (_limit, yaml, otherWolves) => {
    let loopCalls = 0;
    const r = await boot((call) => {
      if (call.first.includes("CHATJOB")) return call.all.includes("tool_result") ? { text: "CHAT-DONE" } : bash(onceCommand);
      if (call.first.includes("LOOPKID")) return { hang: true };
      if (call.all.includes("LOOPJOB")) return [bash(": parked:lg"), spawn("kid", "LOOPKID")][loopCalls++] ?? { text: "SUMMARY: done" };
      if (call.last.includes("MORE")) return spawn("extra", "EXTRAJOB");
      if (call.first.includes("EXTRAJOB")) return { hang: true };
      return call.all.includes("tool_result") ? { text: "WAITING" } : spawn("chat", "CHATJOB");
    }, yaml);
    mkdirSync(file(r, "../slots"), { recursive: true });
    for (let n = 0; n < otherWolves; n++)
      writeFileSync(file(r, `../slots/other~${n}.json`), JSON.stringify({ pid: process.pid, wolf: "other", child: `${n}` }));
    const home = await r.home();
    await r.submit(home, "GO");
    await parked(r, "go");
    await finished(r, home);
    await runLoop(r);
    await parked(r, "lg");
    await holdAll(r);
    openGate(r, "go");
    await heldCalls(r, 1);
    openGate(r, "lg");
    await until("the loop's sub-agent to start", () => r.calls.some((c) => c.first.includes("LOOPKID")), 8_000);
    await drain(r, "DELETE");
    await until("the chat sub-agent's command", () => lines(r, "ran").length);
    await until("the chat sub-agent to finish", async () => (await childrenOf(r, home)).some((c) => c.title === "chat" && c.state === "done"));
    await r.submit(home, "MORE", "followUp");
    await until("the later sub-agent", async () => (await childrenOf(r, home)).find((c) => c.title === "extra"));
    const states = Object.fromEntries((await childrenOf(r, home)).map((c) => [c.title, c.state]));
    expect(states).toMatchObject({ extra: "queued" });
  });

  it.each(["cancel", "restart"] as const)("gives the parent the result of a sub-agent that finishes during a drain exactly once, after a %s", async (end) => {
    const r = await boot((call) => {
      if (call.first.includes("CHILDWORK")) return { text: "CHILD-RESULT parkedresponse:kid" };
      if (call.all.includes("CHILD-RESULT")) return { text: "GOT-IT" };
      return call.all.includes("tool_result") ? { text: "WAITING" } : spawn("kid", "CHILDWORK");
    });
    const home = await r.home();
    await r.submit(home, "GO");
    await parked(r, "kid");
    await finished(r, home);
    await holdAll(r);
    openGate(r, "kid");
    await until("the sub-agent to finish", async () => (await childrenOf(r, home))[0]?.state === "done");
    await heldCalls(r, 1);
    await drained(r);
    expect(r.calls.filter((c) => c.all.includes("CHILD-RESULT"))).toEqual([]);
    if (end === "cancel") await drain(r, "DELETE");
    else await r.restart("clean");
    await until("the parent's answer", async () => (await finished(r, home)).at(-1) === "GOT-IT");
    await r.submit(home, "AGAIN", "followUp");
    await until("a later turn", () => r.calls.some((c) => c.last.includes("AGAIN")));
    const messages = await finished(r, home);
    expect(messages.filter((m) => m.includes("CHILD-RESULT"))).toHaveLength(1);
    expect(r.calls.filter((c) => c.last.includes("CHILD-RESULT"))).toHaveLength(1);
  });

  it("does not resume the sub-agent of a loop run that had ended when the restart came", async () => {
    const r = await boot((call, restarted) => {
      if (call.first.includes("CHILDWORK")) return restarted ? { text: "CHILD-RESULT" } : { hang: true };
      if (!call.all.includes("LOOPJOB")) return { text: "HOME" };
      return call.all.includes("tool_result") ? { text: "SUMMARY: done" } : spawn("kid", "CHILDWORK");
    });
    const home = await r.home();
    await runLoop(r);
    await until("the run's result", () => r.workPosts[0]);
    await until("the sub-agent's call", () => r.calls.some((c) => c.first.includes("CHILDWORK")));
    await r.restart("clean");
    await r.submit(home, "GO");
    await until("the home reply", () => r.calls.some((c) => c.restarted && c.last.includes("GO")));
    await finished(r, home);
    expect(r.calls.filter((c) => c.restarted && c.first.includes("CHILDWORK"))).toEqual([]);
  });

  it("holds the owner's reply in a finished run's thread like any chat", async () => {
    const r = await boot((call) => (call.last.includes("REPLY") ? { text: "ANSWER" } : { text: "SUMMARY: done" }));
    await r.home();
    const { threadId } = await runLoop(r);
    await until("the run's result", () => r.workPosts[0]);
    await holdAll(r);
    await r.submit(threadId, "REPLY");
    await heldCalls(r, 1);
    await drained(r);
    expect(r.calls.filter((c) => c.last.includes("REPLY"))).toEqual([]);
    await drain(r, "DELETE");
    await until("the reply", async () => (await finished(r, threadId)).at(-1)?.endsWith("ANSWER"));
  });

  it("holds the sub-agent a run left behind, without waiting for it", async () => {
    const r = await boot((call) => {
      if (call.first.includes("CHILDWORK")) return bash(onceCommand);
      return call.all.includes("tool_result") ? { text: "SUMMARY: done" } : spawn("kid", "CHILDWORK");
    });
    await r.home();
    await runLoop(r);
    await until("the run's result", () => r.workPosts[0]);
    await parked(r, "go");
    await holdAll(r);
    openGate(r, "go");
    await heldCalls(r, 1);
    await drained(r);
    expect(lines(r, "ran")).toEqual([]);
  });

  it.each([
    ["clean", "run"],
    ["kill", "run"],
    ["clean", "sub-agent"],
    ["kill", "sub-agent"],
  ] as const)("says after a %s restart that a message queued on a loop %s was not sent", async (how, on) => {
    const r = await boot((call) => {
      if (call.first.includes("CHILDWORK")) return { hang: true };
      return on === "run" || call.all.includes("tool_result") ? { hang: true } : spawn("kid", "CHILDWORK");
    });
    await r.home();
    const { threadId } = await runLoop(r);
    await until("the run's calls", () => r.calls.length === (on === "run" ? 1 : 3));
    const target = on === "run" ? threadId : await r.child(threadId);
    await r.streamed(target, "partial");
    await r.submit(target, "OWNER-NOTE", "followUp");
    await r.restart(how);
    const said = async () => JSON.stringify((await r.thread(target)).messages);
    await until("the notice", async () => (await said()).includes("Not sent"), 8_000);
    await until("the cut reply", async () => (await said()).includes("partial"), 8_000);
    const last = (await r.thread(target)).messages.slice(-2).map((m: { text: string }) => m.text);
    expect(last).toEqual(["partial ", 'Not sent, because wolfd restarted and the loop run ended: "OWNER-NOTE"']);
    await r.restart("clean");
    expect((await said()).split("OWNER-NOTE")).toHaveLength(2);
    expect(r.calls.filter((c) => c.all.includes("OWNER-NOTE"))).toEqual([]);
  });

  it.each([
    ["clean", "run"],
    ["kill", "run"],
    ["clean", "sub-agent"],
    ["kill", "sub-agent"],
  ] as const)("keeps the history valid when a %s restart cuts a loop %s off during commands with a message queued", async (how, on) => {
    const r = await boot((call, restarted) => {
      if (restarted) return { text: "ANSWER" };
      const calls = { tools: [bash("echo QUICK-RESULT"), bash(`${rig!.command}; echo SLOW-RESULT`)], say: "BEFORE-CALLS" };
      if (call.first.includes("CHILDWORK")) return calls;
      if (on === "run") return calls;
      return call.all.includes("tool_result") ? { hang: true } : spawn("kid", "CHILDWORK");
    });
    await r.home();
    const { threadId } = await runLoop(r);
    await until("the slow command", () => r.marks().length);
    const target = on === "run" ? threadId : await r.child(threadId);
    const toolResults = async () => (await r.thread(target)).messages.flatMap((m: any) => m.tools ?? []).filter((t: any) => t.result !== undefined);
    await until("the quick result", async () => (await toolResults()).length === 1);
    await r.submit(target, "OWNER-NOTE", "followUp");
    await r.restart(how);
    const notice = 'Not sent, because wolfd restarted and the loop run ended: "OWNER-NOTE"';
    await until("the notice", async () => JSON.stringify((await r.thread(target)).messages).includes("Not sent"), 8_000);
    const saved = (await r.thread(target)).messages;
    expect(saved.slice(-2).map((m: { text: string }) => m.text)).toEqual(["BEFORE-CALLS", notice]);
    expect(saved.at(-2).tools.map((t: any) => t.result !== undefined)).toEqual([true, true]);
    if (on === "sub-agent") {
      await expect(r.submit(target, "OWNER-REPLY")).rejects.toThrow("thread_closed");
      return;
    }
    const before = r.calls.length;
    await r.submit(target, "OWNER-REPLY");
    await until("the model call for the reply", () => r.calls.slice(before).find((c) => c.all.includes("OWNER-REPLY")));
    const messages = JSON.parse(r.calls.slice(before).find((c) => c.all.includes("OWNER-REPLY"))!.all) as { role: string; content: any }[];
    const blocks = (m: { content: any } | undefined, type: string) => (Array.isArray(m?.content) ? m.content.filter((b: any) => b.type === type) : []);
    messages.forEach((m, i) => {
      const asked = blocks(m, "tool_use").map((b: any) => b.id);
      const answered = blocks(messages[i + 1], "tool_result").map((b: any) => b.tool_use_id);
      expect(answered.sort()).toEqual(asked.sort());
    });
    const results = messages.flatMap((m) => blocks(m, "tool_result")).map((b: any) => JSON.stringify(b.content));
    expect(results).toEqual([expect.stringContaining("QUICK-RESULT"), expect.stringContaining("was aborted")]);
    expect(blocks(messages[0], "tool_result")).toEqual([]);
    expect(messages.flatMap((m) => blocks(m, "tool_use")).length).toBeGreaterThanOrEqual(2);
  });

  it("rejects a drain request it does not understand", async () => {
    const r = await boot(() => ({ text: "DONE" }));
    await expect(drain(r, "PUT", { id: "d1", hold: "some", leaseSeconds: 60 })).rejects.toThrow("400");
    expect(await drain(r)).toEqual({ draining: false });
  });
});
