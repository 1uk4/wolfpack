// wolfpack-test: no-cache
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { alive, restartRig, until, type ModelCall, type Reply, type RestartRig } from "./testing/restart-rig.js";

let rig: RestartRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

async function boot(script: (call: ModelCall, restarted: boolean) => Reply, yaml?: string): Promise<RestartRig> {
  rig = await restartRig(script, yaml);
  return rig;
}

const INTERRUPTED = "Tool bash was interrupted and may have partially run";
const hangsUntilRestart = (_: ModelCall, restarted: boolean): Reply => (restarted ? { text: "DONE" } : { hang: true });
const runsCommand = (call: ModelCall): Reply => (call.all.includes("tool_result") ? { text: "DONE" } : { tool: "bash", input: { command: rig!.command } });

const idle = async (r: RestartRig, id: string) =>
  until("the thread to be idle", async () => {
    const t = await r.thread(id);
    return !t.busy && t;
  });
async function settled(r: RestartRig, id: string, count = 1): Promise<string[]> {
  await until("the model calls after the restart", () => r.calls.filter((c) => c.restarted).length >= count);
  const t = await until("the last reply", async () => {
    const now = await idle(r, id);
    return now.messages.at(-1)?.role === "assistant" && now.messages.at(-1).text && now;
  });
  return t.messages.map((m: { text: string }) => m.text);
}

describe.each(["clean", "kill"] as const)("wolfd restarted by a %s stop (real process)", { timeout: 60_000 }, (how) => {
  async function restart(r: RestartRig) {
    const stop = await r.restart(how);
    if (how === "clean") {
      expect(stop.code).toBe(0);
      expect(stop.ms).toBeLessThan(5_000);
    } else expect(stop.signal).toBe("SIGKILL");
    return stop;
  }

  it("mid model call: finishes the same turn with nothing typed, sending the model call a second time", async () => {
    const r = await boot(hangsUntilRestart);
    const home = await r.home();
    await r.submit(home, "GO");
    await r.streamed(home, "partial");
    await restart(r);
    expect(await settled(r, home)).toEqual(["GO", "DONE"]);
    expect(r.calls.map((c) => c.restarted)).toEqual([false, true]);
    expect(r.calls[1]!.all).toBe(r.calls[0]!.all);
  });

  it("reply the owner stopped after a restart: keeps what the owner saw", async () => {
    const r = await boot((call) => (call.all.includes("AGAIN") ? { text: "DONE" } : { hang: true }));
    const home = await r.home();
    await r.submit(home, "GO");
    await r.streamed(home, "partial");
    await r.api("POST", `/v1/threads/${encodeURIComponent(home)}/abort`);
    await idle(r, home);
    await r.submit(home, "AGAIN");
    await restart(r);
    expect(await settled(r, home, 0)).toEqual(["GO", "partial ", "AGAIN", "DONE"]);
  });

  it.each(["with", "without"])("hub down at the restart, %s a saved copy of the workspace rules: the turn keeps its rules", async (copy) => {
    let hangs = false;
    const r = (rig = await restartRig(() => (hangs ? { hang: true } : { text: "DONE" }), "", undefined, { WOLFPACK_HUB_TOKEN: "t" }));
    const home = await r.home();
    r.hub.rules = "RULE-TEXT";
    await restart(r);
    await r.submit(home, "FIRST");
    await until("the rules", () => r.calls.at(-1)?.system.includes("RULE-TEXT"));
    await idle(r, home);
    const before = r.calls.length;
    hangs = true;
    await r.submit(home, "GO");
    await until("the call to hang", () => r.calls.length > before);
    hangs = false;
    r.hub.down = true;
    if (copy === "without") rmSync(join(r.root, "den", "cache", "instructions"), { recursive: true });
    await restart(r);
    await until("the turn to go on", () => r.calls.length > before + 1);
    expect(r.calls.at(-1)!.system).toContain("RULE-TEXT");
    expect(r.calls.at(-1)!.system).not.toContain("could not be read");
    await idle(r, home);
    r.hub.down = false;
    await r.submit(home, "NEXT");
    await until("the next turn", () => r.calls.at(-1)?.last.includes("NEXT"));
    expect(r.calls.at(-1)!.system).toContain("RULE-TEXT");
  });

  const atResume: boolean[] = [];
  const watched = (call: ModelCall, restarted: boolean): Reply => {
    if (restarted) atResume.push(alive(rig!.commandPid()));
    return runsCommand(call);
  };
  const command = async () => {
    atResume.length = 0;
    const r = await boot(watched);
    const home = await r.home();
    await r.submit(home, "GO");
    await until("the command to start", () => r.marks().length);
    const stop = await restart(r);
    return { r, home, stop };
  };

  if (how === "clean")
    it("mid command: stops the command, does not rerun it, and tells the model it was interrupted", async () => {
      const { r, home } = await command();
      expect(await settled(r, home)).toEqual(["GO", "DONE"]);
      await until("the command to be gone", () => !alive(r.commandPid()), 5_000);
      expect(r.marks()).toEqual(["start"]);
      expect(r.calls[1]!.last).toContain(INTERRUPTED);
    });
  else
    it("mid command: ends the command before the turn resumes and tells the model it was interrupted", async () => {
      const { r, home, stop } = await command();
      expect(stop.commandLeft).toBe(true);
      expect(await settled(r, home)).toEqual(["GO", "DONE"]);
      expect(atResume).toEqual([false]);
      expect(r.calls[1]!.last).toContain(INTERRUPTED);
      expect(r.marks()).toEqual(["start"]);
    });

  it("running sub-agent: sends the sub-agent's call again and delivers its result to the parent", async () => {
    const r = await boot((call, restarted) => {
      if (call.first.includes("CHILDWORK")) return restarted ? { text: "CHILD-RESULT" } : { hang: true };
      if (call.all.includes("CHILD-RESULT")) return { text: "GOT-IT" };
      return call.all.includes("tool_result") ? { text: "WAITING" } : { tool: "subagent", input: { agent: "worker", task: "CHILDWORK", cwd: rig!.cwd } };
    });
    const home = await r.home();
    await r.submit(home, "GO");
    await until("the sub-agent's call and the parent's reply", () => r.calls.some((c) => c.first.includes("CHILDWORK")) && r.calls.length === 3);
    await idle(r, home);
    await r.streamed(await r.child(home), "partial");
    await restart(r);
    const texts = await settled(r, home, 2);
    expect(texts.at(-2)).toContain("CHILD-RESULT");
    expect(texts.at(-2)).not.toContain("partial");
    expect(texts.at(-1)).toBe("GOT-IT");
    expect(r.calls.filter((c) => c.restarted && c.first.includes("CHILDWORK"))).toHaveLength(1);
  });

  const spawn = (): Reply => ({ tool: "subagent", input: { agent: "worker", task: "CHILDWORK", cwd: rig!.cwd } });
  const childCalls = (r: RestartRig) => r.calls.filter((c) => c.first.includes("CHILDWORK"));
  const delivered = async (r: RestartRig, id: string) => {
    const texts: string[] = (await idle(r, id)).messages.map((m: { text: string }) => m.text);
    return texts.filter((t) => t.includes("CHILD-RESULT"));
  };

  it("parent mid model call with a running sub-agent: both calls are sent again and the result reaches the parent once", async () => {
    const r = await boot((call, restarted) => {
      if (call.first.includes("CHILDWORK")) return restarted ? { text: "CHILD-RESULT" } : { hang: true };
      if (call.all.includes("CHILD-RESULT")) return { text: "GOT-IT" };
      if (!call.all.includes("tool_result")) return spawn();
      return restarted ? { text: "WAITING" } : { hang: true };
    });
    const home = await r.home();
    await r.submit(home, "GO");
    await until("the parent's and the sub-agent's calls", () => r.calls.length === 3 && childCalls(r).length);
    await restart(r);
    await until("the result to be answered", async () => (await idle(r, home)).messages.at(-1).text === "GOT-IT");
    expect(await delivered(r, home)).toHaveLength(1);
    expect(childCalls(r).map((c) => c.restarted)).toEqual([false, true]);
  });

  const childCommand = async () => {
    atResume.length = 0;
    const r = await boot((call, restarted) => {
      if (call.first.includes("CHILDWORK")) {
        if (restarted) atResume.push(alive(rig!.commandPid()));
        return call.all.includes("tool_result") ? { text: "CHILD-RESULT" } : runsCommand(call);
      }
      if (call.all.includes("CHILD-RESULT")) return { text: "GOT-IT" };
      return call.all.includes("tool_result") ? { text: "WAITING" } : spawn();
    });
    const home = await r.home();
    await r.submit(home, "GO");
    await until("the sub-agent's command and the parent's reply", () => r.marks().length && r.calls.length === 3);
    await idle(r, home);
    const stop = await restart(r);
    await until("the result to be answered", async () => (await idle(r, home)).messages.at(-1).text === "GOT-IT");
    expect(await delivered(r, home)).toHaveLength(1);
    expect(childCalls(r).filter((c) => c.restarted)).toHaveLength(1);
    expect(childCalls(r).at(-1)!.last).toContain(INTERRUPTED);
    return { r, stop };
  };

  if (how === "clean")
    it("sub-agent mid command: stops the command, does not rerun it, and delivers the sub-agent's result once", async () => {
      const { r } = await childCommand();
      await until("the command to be gone", () => !alive(r.commandPid()), 5_000);
      expect(r.marks()).toEqual(["start"]);
    });
  else
    it("sub-agent mid command: ends the command before the sub-agent resumes", async () => {
      const { r, stop } = await childCommand();
      expect(stop.commandLeft).toBe(true);
      expect(atResume).toEqual([false]);
      expect(r.marks()).toEqual(["start"]);
    });

  it("open question card: keeps the card, and answering it continues the thread", async () => {
    const pages = [{ title: "Q", questions: [{ id: "answer", ask: "Go on?", kind: "free", required: true }] }];
    const r = await boot((call) => (call.all.includes("tool_result") ? { text: "DONE" } : { tool: "ask", input: { pages } }));
    const home = await r.home();
    await r.submit(home, "GO");
    const callId = await until("the card", async () => (await r.thread(home)).pendingCards?.[0]?.callId as string);
    await restart(r);
    expect((await r.thread(home)).pendingCards.map((c: { callId: string }) => c.callId)).toEqual([callId]);
    await r.api("POST", `/v1/threads/${encodeURIComponent(home)}/cards/${callId}/submit`, { answers: { answer: { value: "forty-two" } } });
    await settled(r, home);
    expect(r.calls.map((c) => c.restarted)).toEqual([false, true]);
    expect(r.calls[1]!.last).toContain("forty-two");
  });

  it.each([
    ["queued", "followUp"],
    ["steered", "steer"],
  ] as const)("%s message: keeps it and runs it after the resumed turn", async (disposition, whenBusy) => {
    const r = await boot(hangsUntilRestart);
    const home = await r.home();
    await r.submit(home, "GO");
    await until("the model call", () => r.calls.length);
    expect((await r.submit(home, "SECOND", whenBusy)).disposition).toBe(disposition);
    await restart(r);
    expect(await settled(r, home, 2)).toEqual(["GO", "DONE", "SECOND", "DONE"]);
  });

  const runLoop = (r: RestartRig) => r.api("POST", "/v1/wolves/w1/loops/run", { workId: "work-demo-loop1", runId: "run1", whenBusy: "parallel" });
  const ofRun = (r: RestartRig) => r.calls.filter((c) => c.restarted && (c.all.includes("LOOPJOB") || c.first.includes("CHILDWORK")));
  async function otherThreadRuns(r: RestartRig, home: string) {
    expect(await settled(r, home)).toEqual(["GO", "DONE"]);
    await r.submit(home, "AGAIN");
    await until("the second turn", async () => (await idle(r, home)).messages.length === 4);
  }

  it("loop run: reports it failed, closes its thread and never runs its turn again", async () => {
    const r = await boot(hangsUntilRestart);
    const home = await r.home();
    await r.submit(home, "GO");
    const { threadId } = await runLoop(r);
    await until("both model calls", () => r.calls.length === 2);
    await restart(r);
    const result = await until("the run's result", () => r.workPosts[0]);
    expect(result.path).toBe("/v1/work/work-demo-loop1/loop/runs/run1/result");
    expect(result.body).toMatchObject({ status: "failed", summary: "wolfd restarted" });
    await otherThreadRuns(r, home);
    expect(ofRun(r)).toEqual([]);
    expect(await r.thread(threadId)).toMatchObject({ busy: false, closed: true, closedReason: "wolfd restarted" });
  });

  it("loop run with a running sub-agent: runs neither again", async () => {
    const r = await boot((call, restarted) => {
      if (restarted) return { text: "DONE" };
      if (call.all.includes("LOOPJOB") && !call.all.includes("tool_result"))
        return { tool: "subagent", input: { agent: "worker", task: "CHILDWORK", cwd: rig!.cwd } };
      return { hang: true };
    });
    const home = await r.home();
    await r.submit(home, "GO");
    await runLoop(r);
    await until("the home, loop and sub-agent calls", () => r.calls.length === 4 && r.calls.some((c) => c.first.includes("CHILDWORK")));
    await restart(r);
    await otherThreadRuns(r, home);
    expect(ofRun(r)).toEqual([]);
    expect(r.workPosts).toHaveLength(1);
  });

  it("loop run cut off again before its failure is reported: the next start reports it and still does not run it", async () => {
    const r = await boot(hangsUntilRestart);
    const home = await r.home();
    await r.submit(home, "GO");
    const { threadId } = await runLoop(r);
    await until("both model calls", () => r.calls.length === 2);
    r.hub.holdsResults = true;
    await restart(r);
    await until("the unanswered report", () => r.workPosts.length === 1);
    r.hub.holdsResults = false;
    await restart(r);
    await until("the report again", () => r.workPosts.length === 2);
    await otherThreadRuns(r, home);
    expect(ofRun(r)).toEqual([]);
    await until("the thread to be closed", async () => (await r.thread(threadId)).closedReason === "wolfd restarted");
  });
});

describe("what a killed wolfd's command leaves behind (real process)", { timeout: 60_000 }, () => {
  async function killDuring(lines: string[]) {
    const command = ["echo $$ >> pid", ...lines, "echo start >> marker", "wait"].join("\n");
    const r = await boot((call) => (call.all.includes("tool_result") ? { text: "DONE" } : { tool: "bash", input: { command } }));
    const home = await r.home();
    await r.submit(home, "GO");
    await until("the command to start", () => r.marks().length);
    const pids = r.pids();
    await r.restart("kill");
    await settled(r, home);
    return pids.map(alive);
  }
  const node = `${JSON.stringify(process.execPath)} -e "setTimeout(()=>{},50000)"`;

  it("ends its child processes too", async () => {
    expect(await killDuring(["/bin/sleep 50 & echo $! >> pid", `${node} & echo $! >> pid`])).toEqual([false, false, false]);
  });

  it("keeps a process marked WOLFPACK_KEEP while ending the command", async () => {
    expect(await killDuring([`sh -c 'WOLFPACK_KEEP=$$ exec ${node.replaceAll("'", "")}' & echo $! >> pid`])).toEqual([false, true]);
  });
});
