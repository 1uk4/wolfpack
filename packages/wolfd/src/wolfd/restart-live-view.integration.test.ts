// wolfpack-test: no-cache
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { restartRig, until, type Follower, type ModelCall, type Reply, type RestartRig } from "./testing/restart-rig.js";

const ENTRY = fileURLToPath(new URL("../../dist/wolfd/testing/drain-wolfd.js", import.meta.url));

let rig: RestartRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

async function boot(script: (call: ModelCall, restarted: boolean) => Reply): Promise<RestartRig> {
  rig = await restartRig(script, "", ENTRY);
  return rig;
}

const drain = (r: RestartRig, method = "GET", body?: unknown) => r.api(method, "/v1/wolves/w1/drain", body);

async function saved(r: RestartRig, id: string, last: string): Promise<string[]> {
  const t = await until("the last reply", async () => {
    const now = await r.thread(id);
    return !now.busy && now.messages.at(-1)?.text.endsWith(last) && now;
  });
  return t.messages.map((m: { text: string }) => m.text.replaceAll("\n", ""));
}

async function matches(view: Follower, texts: string[]) {
  await until("the console to show the saved thread", () => JSON.stringify(view.texts()) === JSON.stringify(texts), 5_000).catch(() => {});
  expect(view.texts()).toEqual(texts);
}

const replacedCleanly = (view: Follower, cut: string, next: string) =>
  expect(view.shown.map((texts) => texts.join("|")).filter((seen) => seen.includes(cut) && seen.includes(next))).toEqual([]);

function gate() {
  let open = () => {};
  const passed = new Promise<void>((done) => (open = done));
  return { open, passed };
}

const bash = (command: string) => ({ tool: "bash", input: { command } });

describe.each(["clean", "kill"] as const)("what a console shows after a %s restart (real process)", { timeout: 60_000 }, (how) => {
  async function cutReply(opened: "before" | "after") {
    const next = gate();
    const r = await boot((_, restarted) => (restarted ? { text: "DONE", after: next.passed } : { hang: true }));
    const home = await r.home();
    await r.submit(home, "GO");
    const early = opened === "before" ? r.follow(home) : undefined;
    await (early ? until("the partial reply", () => early.texts().includes("partial ")) : r.streamed(home, "partial"));
    const seen = early?.shown.length ?? 0;
    await r.restart(how);
    const view = early ?? r.follow(home);
    await until("the console to hear from the restarted wolf", () => view.shown.length > seen);
    next.open();
    await matches(view, await saved(r, home, "DONE"));
    replacedCleanly(view, "partial", "DONE");
  }

  it("connected across it during a reply: the cut-off text gives way to the new reply", () => cutReply("before"));

  it("opened just after it: the cut-off text gives way to the new reply", () => cutReply("after"));

  it("opened while the model is being asked again: shows the cut-off text once, then only the new reply", async () => {
    const next = gate();
    const r = await boot((_, restarted) => (restarted ? { text: "DONE", after: next.passed } : { hang: true }));
    const home = await r.home();
    await r.submit(home, "GO");
    await r.streamed(home, "partial");
    await r.restart(how);
    await until("the model to be asked again", () => r.calls.some((c) => c.restarted));
    const view = r.follow(home);
    await until("the console to show something", () => view.shown.length);
    expect(view.texts().join("|").split("partial")).toHaveLength(2);
    expect((await r.thread(home)).messages.map((m: { text: string }) => m.text)).toEqual(["GO"]);
    next.open();
    await matches(view, await saved(r, home, "DONE"));
    replacedCleanly(view, "partial", "DONE");
  });

  it("connected on a page of the newest messages: stays paged, keeps the older ones and loses the cut text", async () => {
    const next = gate();
    const r = await boot((call, restarted) => {
      if (!call.all.includes("GO")) return { text: "OLD" };
      return restarted ? { text: "DONE", after: next.passed } : { hang: true };
    });
    const home = await r.home();
    for (const n of [1, 2, 3]) {
      await r.submit(home, `Q${n}`);
      await saved(r, home, "OLD");
    }
    await r.submit(home, "GO");
    await r.streamed(home, "partial");
    await r.restart(how);
    await until("the model to be asked again", () => r.calls.some((c) => c.restarted));
    const view = r.follow(home, "?limit=3");
    await until("the first page", () => view.pages.length);
    await view.older();
    next.open();
    await matches(view, await saved(r, home, "DONE"));
    expect(view.pages.length).toBeGreaterThan(1);
    expect(Math.max(...view.pages)).toBeLessThanOrEqual(3);
    replacedCleanly(view, "partial", "DONE");
  });

  it("sub-agent's thread: the cut-off text gives way to the new reply", async () => {
    const next = gate();
    const r = await boot((call, restarted) => {
      if (call.first.includes("CHILDWORK")) return restarted ? { text: "CHILD-RESULT", after: next.passed } : { hang: true };
      return call.all.includes("tool_result") ? { text: "WAITING" } : { tool: "subagent", input: { agent: "worker", task: "CHILDWORK", cwd: rig!.cwd } };
    });
    const home = await r.home();
    await r.submit(home, "GO");
    await until("the sub-agent's call", () => r.calls.some((c) => c.first.includes("CHILDWORK")) && r.calls.length === 3);
    const child = await r.child(home);
    const view = r.follow(child);
    await until("the partial reply", () => view.texts().includes("partial "));
    const seen = view.shown.length;
    await r.restart(how);
    await until("the console to hear from the restarted wolf", () => view.shown.length > seen);
    next.open();
    await matches(view, await saved(r, child, "CHILD-RESULT"));
    replacedCleanly(view, "partial", "CHILD-RESULT");
  });

  it("finished tool call, then a reply cut off: keeps the finished round once and drops only the cut text", async () => {
    const next = gate();
    const r = await boot((call, restarted) => {
      if (!call.all.includes("tool_result")) return { tools: [bash("echo ok")], say: "FIRST" };
      return restarted ? { text: "DONE", after: next.passed } : { hang: true };
    });
    const home = await r.home();
    const view = r.follow(home);
    await r.submit(home, "GO");
    await until("the partial reply", () => view.texts().join().includes("partial "));
    const seen = view.shown.length;
    await r.restart(how);
    await until("the console to hear from the restarted wolf", () => view.shown.length > seen);
    next.open();
    await matches(view, await saved(r, home, "DONE"));
    replacedCleanly(view, "partial", "DONE");
  });

  it("finished tool call followed by one held by a drain: shows each round once", async () => {
    const r = await boot((call) =>
      call.all.includes("tool_result")
        ? { text: "DONE" }
        : { tools: [bash(`${rig!.command}; echo FIRST-RESULT`), bash(": parked:go; echo SECOND-RESULT")], say: "FIRST" },
    );
    const home = await r.home();
    const view = r.follow(home);
    await r.submit(home, "GO");
    await until("the first command to start", () => r.marks().length);
    await until("the second call to park", () => existsSync(join(r.cwd, "go.parked")));
    await drain(r, "PUT", { id: "d1", hold: "all", leaseSeconds: 60 });
    writeFileSync(join(r.cwd, "go"), "");
    await until("the second call to be held", async () => (await drain(r)).held === 1);
    r.finishCommand();
    await until("the drain to finish", async () => (await drain(r)).state === "drained");
    await r.restart(how);
    await matches(view, await saved(r, home, "DONE"));
  });

  it("reply the owner stopped: keeps what the owner saw", async () => {
    const r = await boot((call) => (call.all.includes("AGAIN") ? { text: "DONE" } : { hang: true }));
    const home = await r.home();
    const view = r.follow(home);
    await r.submit(home, "GO");
    await until("the partial reply", () => view.texts().includes("partial "));
    await r.api("POST", `/v1/threads/${encodeURIComponent(home)}/abort`);
    await until("the stop", async () => !(await r.thread(home)).busy);
    await r.submit(home, "AGAIN");
    await r.restart(how);
    const texts = await saved(r, home, "DONE");
    expect(texts).toEqual(["GO", "partial ", "AGAIN", "DONE"]);
    await matches(view, texts);
  });

  it("reply cut by a steered message: keeps what the owner saw", async () => {
    const r = await boot((call, restarted) => (restarted || call.all.includes("STEER") ? { text: "DONE" } : { hang: true }));
    const home = await r.home();
    const view = r.follow(home);
    await r.submit(home, "GO");
    await until("the partial reply", () => view.texts().includes("partial "));
    await r.submit(home, "STEER", "steer");
    await r.restart(how);
    await matches(view, await saved(r, home, "DONE"));
  });
});
