// wolfpack-test: no-cache
import { existsSync, readFileSync, writeFileSync } from "node:fs";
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

async function boot(script: (call: ModelCall, restarted: boolean) => Reply): Promise<RestartRig> {
  rig = await restartRig(script, "", ENTRY);
  return rig;
}

const file = (r: RestartRig, name: string) => join(r.cwd, name);
const lines = (r: RestartRig, name: string) => (existsSync(file(r, name)) ? readFileSync(file(r, name), "utf8").split("\n").filter(Boolean) : []);
const drain = async (r: RestartRig, method = "GET", body?: unknown) => {
  const url = readFileSync(join(r.root, "drain-url"), "utf8");
  return (await fetch(url, { method, ...(body ? { body: JSON.stringify(body) } : {}) })).json() as Promise<any>;
};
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
    await until("the drain to finish", async () => (await drain(r)).state === "drained");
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

describe("a loop run under a drain (real process)", { timeout: 60_000 }, () => {
  it("has its model call held", async () => {
    const r = await boot(() => ({ text: "DONE" }));
    await holdAll(r);
    await r.api("POST", "/v1/wolves/w1/loops/run", { workId: "work-demo-loop1", runId: "run1", whenBusy: "parallel" });
    await heldCalls(r, 1);
    expect(r.calls).toHaveLength(0);
    await drain(r, "DELETE");
    await until("the run's result", () => r.workPosts[0]);
    expect(r.calls).toHaveLength(1);
  });
});
