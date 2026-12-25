/** Machine-side command handlers. Fakes only: an injected journalctl runner, a temp log file. */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type LinkCmd, type LinkCmdResult, UPDATE_COMPONENTS } from "@wolfpack/protocol";
import type { KeyHandler } from "../ports/key-handler.js";
import type { Updater } from "../services/updater/updater.js";
import { canRestartSelf, createCommandRunner, readWolfStatus, restartWolves, type WolfControl } from "./commands.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "workerd-cmd-"));
  dirs.push(d);
  return d;
};
const logs = (service: string, lines: number): LinkCmd => ({ t: "cmd", id: "c-1", kind: "logs.fetch", args: { service, lines } });

describe("logs.fetch", () => {
  it("on Linux reads the allowlisted unit's journal and returns the lines untouched", async () => {
    // The fake journal only answers for the right unit and line count, so a wrong argv returns nothing.
    const r = createCommandRunner({
      platform: "linux",
      runJournal: async (argv) => (argv.join(" ") === "-u workerd.service -n 2 --no-pager" ? "Nov 12 a  password=hunter2\nNov 12 b\n" : ""),
    });
    const res = await r.handle(logs("workerd", 2));
    expect(res).toEqual({ t: "cmd.result", id: "c-1", ok: true, data: { lines: ["Nov 12 a  password=hunter2", "Nov 12 b"], truncated: false } });
  });

  it("answers unknown_service for a service with no log source, running nothing, on every platform", async () => {
    let ran = false;
    const r = createCommandRunner({ platform: "linux", runJournal: async () => ((ran = true), "") });
    expect(await r.handle(logs("sshd", 5))).toMatchObject({ ok: false, code: "unknown_service", message: "no log for sshd on this machine" });
    expect(ran).toBe(false);
    // The Mac app keeps no workerd log file of its own (its stdout goes to the shared main.log), so there is no source.
    expect(await createCommandRunner({ platform: "darwin" }).handle(logs("workerd", 5))).toMatchObject({
      ok: false,
      code: "unknown_service",
      message: "no log for workerd on this machine",
    });
  });

  it("ignores a wolf log source named like a default unit, with a warning, instead of shadowing it", async () => {
    const f = join(tmp(), "w.log");
    writeFileSync(f, "from the wolf file\n");
    const warned: string[] = [];
    const r = createCommandRunner({
      platform: "linux",
      logSources: () => ({ workerd: { file: f } }),
      runJournal: async () => "from the journal\n",
      log: (m) => warned.push(m),
    });
    expect(await r.handle(logs("workerd", 5))).toMatchObject({ ok: true, data: { lines: ["from the journal"] } });
    await r.handle(logs("workerd", 5));
    expect(warned.filter((m) => m.includes("workerd"))).toHaveLength(1); // once, not on every call
  });

  it("on Mac returns the tail of the service's log file", async () => {
    const f = join(tmp(), "wolf.log");
    writeFileSync(f, Array.from({ length: 10 }, (_, i) => `line ${i}`).join("\n") + "\n");
    const r = createCommandRunner({ platform: "darwin", logSources: () => ({ alpha: { file: f } }) });
    const res = await r.handle(logs("alpha", 3));
    expect(res).toMatchObject({ ok: true, data: { lines: ["line 7", "line 8", "line 9"], truncated: false } });
  });

  it("marks a file tail truncated when the file was cut, and starts at a whole line", async () => {
    const f = join(tmp(), "big.log");
    writeFileSync(f, Array.from({ length: 1000 }, (_, i) => `${String(i).padStart(4, "0")} ${"x".repeat(595)}`).join("\n") + "\n"); // 600 KB > the read window
    const r = createCommandRunner({ platform: "darwin", logSources: () => ({ alpha: { file: f } }) });
    const data = ((await r.handle(logs("alpha", 3))) as { data: { lines: string[]; truncated: boolean } }).data;
    expect(data.lines.map((l) => l.slice(0, 4))).toEqual(["0997", "0998", "0999"]);
    expect(data.truncated).toBe(true);
  });

  it("answers a fixed message, with no path or errno text, when a log file cannot be read", async () => {
    const r = createCommandRunner({ platform: "darwin", logSources: () => ({ alpha: { file: "/nonexistent-dir/secret-name.log" } }) });
    const res = await r.handle(logs("alpha", 3));
    expect(res).toEqual({ t: "cmd.result", id: "c-1", ok: false, code: "internal", message: "log file not readable" });
  });

  it("retries with fewer lines when journalctl overflows its buffer, so the newest lines come back, marked truncated", async () => {
    const argvs: string[] = [];
    const overflow = Object.assign(new Error("maxBuffer exceeded"), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", stdout: "oldest\nolder" });
    const r = createCommandRunner({
      platform: "linux",
      runJournal: async (argv) => {
        argvs.push(argv[argv.indexOf("-n") + 1]!);
        if (argv[argv.indexOf("-n") + 1] === "5000") throw overflow;
        return "newer\nnewest\n";
      },
    });
    const res = await r.handle(logs("workerd", 5000));
    expect(res).toEqual({ t: "cmd.result", id: "c-1", ok: true, data: { lines: ["newer", "newest"], truncated: true } });
    expect(argvs).toEqual(["5000", "500"]);
  });

  it("when even the retry overflows, uses the partial output without its cut-off last line, marked truncated", async () => {
    // journalctl prints oldest first, so the partial output holds the oldest lines and ends mid-line.
    const stdout = Array.from({ length: 1000 }, (_, i) => `${String(i).padStart(4, "0")} ${"x".repeat(595)}`).join("\n") + "\n1000 cut-of";
    const r = createCommandRunner({
      platform: "linux",
      runJournal: async () => {
        throw Object.assign(new Error("maxBuffer exceeded"), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", stdout });
      },
    });
    const res = await r.handle(logs("workerd", 1000));
    expect(res).toMatchObject({ ok: true, data: { truncated: true } });
    const lines = (res as { data: { lines: string[] } }).data.lines;
    expect(lines.at(-1)!.startsWith("0999")).toBe(true);
    expect(Buffer.byteLength(lines.join("\n"))).toBeLessThanOrEqual(256 * 1024);
  });

  it("cuts a single oversized line without splitting a UTF-8 character", async () => {
    const r = createCommandRunner({ platform: "linux", runJournal: async () => "é".repeat(200_000) + "\n" }); // 400 KB, one line
    const data = ((await r.handle(logs("workerd", 5))) as { data: { lines: string[]; truncated: boolean } }).data;
    expect(data.truncated).toBe(true);
    expect(data.lines[0]).not.toContain("\uFFFD");
    expect(Buffer.byteLength(data.lines[0]!)).toBeLessThanOrEqual(256 * 1024);
  });

  it("caps the reply at 256 KB, keeping the newest lines, and sets truncated", async () => {
    const big = Array.from({ length: 1000 }, (_, i) => `${String(i).padStart(4, "0")} ${"x".repeat(595)}`).join("\n"); // ~600 KB
    const r = createCommandRunner({ platform: "linux", runJournal: async () => big });
    const res = await r.handle(logs("workerd", 1000));
    const data = (res as { data: { lines: string[]; truncated: boolean } }).data;
    expect(data.truncated).toBe(true);
    expect(data.lines.at(-1)!.startsWith("0999")).toBe(true);
    expect(data.lines.join("\n").length).toBeLessThanOrEqual(256 * 1024);
    expect(data.lines.length).toBeGreaterThan(300);
  });

  it("answers internal, not a throw, when journalctl fails", async () => {
    const r = createCommandRunner({
      platform: "linux",
      runJournal: async () => {
        throw new Error("journalctl: not found");
      },
    });
    expect(await r.handle(logs("workerd", 5))).toMatchObject({ ok: false, code: "internal" });
  });

  it("advertises only logs.fetch until handlers are injected, and each kind only with its handler", () => {
    expect(createCommandRunner().supported()).toEqual(["logs.fetch"]);
    expect(createCommandRunner({ wolves: fakeWolves() }).supported()).toEqual(["logs.fetch", "wolves.restart"]);
    expect(createCommandRunner({ restartSelf: { stop: async () => {}, exit: () => {} } }).supported()).toEqual(["logs.fetch", "workerd.restart"]);
    expect(createCommandRunner({ keys: { set: async () => ({ ok: true }), remove: async () => ({ ok: true }) }, hostId: "box" }).supported()).toEqual([
      "logs.fetch",
      "key.set",
      "key.remove",
    ]);
  });
});

describe("update.run", () => {
  const upd = (args: unknown): LinkCmd => ({ t: "cmd", id: "c-7", kind: "update.run", args }) as LinkCmd;
  /** A fake systemctl: records argv; `active` is the ActiveState it reports for every unit. */
  const fakeCtl = (active = "inactive", startCode = 0) => {
    const calls: string[][] = [];
    return {
      calls,
      update: {
        systemctl: async (argv: string[]) => (calls.push(argv), argv[0] === "show" ? { code: 0, stdout: `${active}\n` } : { code: startCode, stdout: "" }),
      },
    };
  };
  const starts = (calls: string[][]) => calls.filter((a) => a.includes("start")).map((a) => a.at(-1));

  it("puts systemctl's stderr in the update_failed message", async () => {
    const update = {
      systemctl: async (argv: string[]) => (argv[0] === "show" ? { code: 0, stdout: "inactive\n" } : { code: 1, stdout: "", stderr: "Access denied\n" }),
    };
    expect(await createCommandRunner({ update }).handle(upd({}))).toMatchObject({
      ok: false,
      code: "update_failed",
      message: "systemctl exited 1: Access denied",
    });
  });

  it("starts the normal unit, the retry unit when clearFailed, and the per-component template, by fixed name", async () => {
    const c = fakeCtl();
    const r = createCommandRunner({ update: c.update });
    expect(await r.handle(upd({}))).toMatchObject({ ok: true });
    await r.handle(upd({ clearFailed: true }));
    await r.handle(upd({ component: "workerd" }));
    await r.handle(upd({ component: "hubd", clearFailed: true }));
    expect(starts(c.calls)).toEqual([
      "wolfpack-auto-update-now.service",
      "wolfpack-auto-update-retry.service",
      "wolfpack-auto-update-now@workerd.service",
      "wolfpack-auto-update-retry@hubd.service",
    ]);
    expect(c.calls.find((a) => a.includes("start"))).toEqual(["--no-ask-password", "--no-block", "start", "wolfpack-auto-update-now.service"]);
  });

  it("every unit it starts is one the host's polkit rule lets workerd-wolves start", async () => {
    // Evaluate the real rule file (deploy/auto-update/50-workerd-wolves.rules) in a stand-in polkit, so the rule and runUpdate cannot drift.
    const src = readFileSync(join(import.meta.dirname, "..", "..", "..", "..", "deploy", "auto-update", "50-workerd-wolves.rules"), "utf8");
    const rules: Array<(a: unknown, s: unknown) => unknown> = [];
    const polkit = { Result: { YES: "yes" }, addRule: (f: (a: unknown, s: unknown) => unknown) => rules.push(f) };
    new Function("polkit", src)(polkit);
    const allows = (unit: string, verb: string) => {
      const action = { id: "org.freedesktop.systemd1.manage-units", lookup: (k: string) => (k === "unit" ? unit : k === "verb" ? verb : undefined) };
      return rules.some((f) => f(action, { user: "workerd-wolves" }) === "yes");
    };
    const c = fakeCtl();
    const r = createCommandRunner({ update: c.update });
    for (const component of [undefined, ...UPDATE_COMPONENTS])
      for (const clearFailed of [false, true]) expect(await r.handle(upd({ component, clearFailed }))).toMatchObject({ ok: true });
    const units = starts(c.calls);
    expect(units).toHaveLength(10);
    expect(units.filter((u) => !allows(u!, "start"))).toEqual([]);
    expect([
      allows("wolfpack-auto-update-retry@hubd.service", "stop"),
      allows("wolfpack-rollback@hubd.service", "start"),
      allows("wolfpack-auto-update.service", "start"),
    ]).toEqual([false, false, false]);
  });

  it("refuses a component outside the allowlist without running systemctl", async () => {
    const c = fakeCtl();
    for (const component of ["../x", "console;rm"])
      expect(await createCommandRunner({ update: c.update }).handle(upd({ component }))).toMatchObject({ ok: false, code: "internal" });
    expect(c.calls).toEqual([]);
  });

  it("checks the three units' ActiveState together with exact systemctl argv, and a hung systemctl does not hold the command up", async () => {
    const calls: string[][] = [];
    const update = {
      showTimeoutMs: 30,
      systemctl: (argv: string[]) => (
        calls.push(argv),
        argv[0] === "show" ? new Promise<{ code: number; stdout: string }>(() => {}) : Promise.resolve({ code: 0, stdout: "" })
      ),
    };
    const t0 = Date.now();
    expect(await createCommandRunner({ update }).handle(upd({ component: "hubd" }))).toMatchObject({
      ok: true,
      data: { unit: "wolfpack-auto-update-now@hubd.service" },
    });
    expect(Date.now() - t0).toBeLessThan(100); // three hung reads waited together, not one after another
    expect(calls).toEqual([
      ["show", "wolfpack-auto-update-now.service", "-p", "ActiveState", "--value"],
      ["show", "wolfpack-auto-update-retry.service", "-p", "ActiveState", "--value"],
      ["show", "wolfpack-auto-update-now@hubd.service", "-p", "ActiveState", "--value"],
      ["--no-ask-password", "--no-block", "start", "wolfpack-auto-update-now@hubd.service"],
    ]);
  });

  it("answers update_busy while an update unit is activating, and update_failed when systemctl fails", async () => {
    const busy = fakeCtl("activating");
    expect(await createCommandRunner({ update: busy.update }).handle(upd({}))).toMatchObject({ ok: false, code: "update_busy" });
    expect(starts(busy.calls)).toEqual([]);
    expect(await createCommandRunner({ update: fakeCtl("inactive", 1).update }).handle(upd({}))).toMatchObject({
      ok: false,
      code: "update_failed",
      message: "systemctl exited 1",
    });
  });

  it("is advertised only when an updater is injected", () => {
    expect(createCommandRunner().supported()).not.toContain("update.run");
    expect(createCommandRunner({ update: fakeCtl().update }).supported()).toContain("update.run");
  });
});

/** A fake supervisor: three wolves, alpha is mid-reply, bob is stopped, cy fails to restart. */
function fakeWolves(): WolfControl & { restarted: string[] } {
  const restarted: string[] = [];
  const st: Record<string, { wasActive: boolean; midReply: boolean }> = {
    alpha: { wasActive: true, midReply: true },
    bob: { wasActive: false, midReply: false },
    cy: { wasActive: true, midReply: false },
  };
  return {
    restarted,
    names: () => Object.keys(st),
    status: async (n) => st[n]!,
    restart: async (n) => {
      if (n === "cy") throw new Error("adopted wolfd has no process handle");
      restarted.push(n);
    },
  };
}

describe("wolves.restart", () => {
  it("reads each wolf's status before restarting and names the wolves, reporting midReply", async () => {
    const w = fakeWolves();
    const res = await restartWolves(w, ["alpha", "bob"]);
    expect(res).toEqual({
      ok: true,
      data: {
        restarted: [
          { wolf: "alpha", wasActive: true, midReply: true },
          { wolf: "bob", wasActive: false, midReply: false },
        ],
      },
    });
    expect(w.restarted).toEqual(["alpha", "bob"]);
  });

  it("with no wolf named restarts all of them; the status read alone restarts nothing", async () => {
    const w = fakeWolves();
    expect(await readWolfStatus(w)).toEqual([
      { wolf: "alpha", wasActive: true, midReply: true },
      { wolf: "bob", wasActive: false, midReply: false },
      { wolf: "cy", wasActive: true, midReply: false },
    ]);
    expect(w.restarted).toEqual([]);
    const res = await restartWolves(w);
    expect(w.restarted).toEqual(["alpha", "bob"]);
    expect(res).toMatchObject({ ok: false, code: "restart_failed" });
  });

  it("an unconfirmed restart is reported as ok with the message 'restarted, but could not confirm'", async () => {
    const w: WolfControl = { names: () => ["alpha"], status: async () => ({ wasActive: true, midReply: false }), restart: async () => ({ unconfirmed: true }) };
    const res = await createCommandRunner({ wolves: w }).handle({ t: "cmd", id: "c-8", kind: "wolves.restart", args: {} });
    expect(res).toEqual({
      t: "cmd.result",
      id: "c-8",
      ok: true,
      message: "restarted, but could not confirm",
      data: { restarted: [{ wolf: "alpha", wasActive: true, midReply: false }] },
    });
  });

  it("an unknown wolf name restarts nothing and says not_found", async () => {
    const w = fakeWolves();
    expect(await restartWolves(w, ["nope"])).toMatchObject({ ok: false, code: "not_found" });
    expect(w.restarted).toEqual([]);
  });

  it("starts every restart before any finishes, so many wolves fit the hub's timeout", async () => {
    const started: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const w: WolfControl = {
      names: () => ["a", "b", "c"],
      status: async () => ({ wasActive: true, midReply: false }),
      restart: async (n) => (started.push(n), gate),
    };
    const done = restartWolves(w);
    await vi.waitFor(() => expect(started).toEqual(["a", "b", "c"]));
    release();
    expect(await done).toMatchObject({ ok: true, data: { restarted: [{ wolf: "a" }, { wolf: "b" }, { wolf: "c" }] } });
  });

  it("the runner dispatches wolves.restart to the injected control", async () => {
    const r = createCommandRunner({ wolves: fakeWolves() });
    const res = await r.handle({ t: "cmd", id: "c-9", kind: "wolves.restart", args: { wolf: "bob" } });
    expect(res).toEqual({ t: "cmd.result", id: "c-9", ok: true, data: { restarted: [{ wolf: "bob", wasActive: false, midReply: false }] } });
  });
});

describe("workerd.restart", () => {
  const cmd: LinkCmd = { t: "cmd", id: "c-5", kind: "workerd.restart", args: {} };
  it("acks first, then stops workerd cleanly, and exits 75 only after the stop finished", async () => {
    const order: string[] = [];
    const r = createCommandRunner({ restartSelf: { stop: async () => void order.push("stop"), exit: (code) => order.push(`exit ${code}`) } });
    const res = await r.handle(cmd);
    order.push("ack " + (res.ok ? "ok" : "fail"));
    r.afterSend(cmd, res);
    await vi.waitFor(() => expect(order).toContain("exit 75"));
    expect(order).toEqual(["ack ok", "stop", "exit 75"]);
  });

  it("exits 75 anyway when the stop hangs past the fallback time", async () => {
    vi.useFakeTimers();
    try {
      const exits: number[] = [];
      const r = createCommandRunner({ restartSelf: { stop: () => new Promise<void>(() => {}), exit: (c) => exits.push(c), fallbackMs: 10_000 } });
      r.afterSend(cmd, { t: "cmd.result", id: "c-5", ok: true });
      await vi.advanceTimersByTimeAsync(9_999);
      expect(exits).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(exits).toEqual([75]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("two workerd.restart commands stop and exit once", async () => {
    const events: string[] = [];
    const r = createCommandRunner({ restartSelf: { stop: async () => void events.push("stop"), exit: (c) => events.push(`exit ${c}`) } });
    const ack: LinkCmdResult = { t: "cmd.result", id: "c-5", ok: true };
    r.afterSend(cmd, ack);
    r.afterSend({ ...cmd, id: "c-6" }, { ...ack, id: "c-6" });
    await vi.waitFor(() => expect(events).toContain("exit 75"));
    await new Promise((res) => setTimeout(res, 20));
    expect(events).toEqual(["stop", "exit 75"]);
  });

  it("does not exit after a different command or a failed ack", async () => {
    const exits: number[] = [];
    const r = createCommandRunner({ restartSelf: { stop: async () => {}, exit: (c) => exits.push(c) } });
    r.afterSend({ ...cmd, kind: "logs.fetch", args: { service: "workerd", lines: 1 } }, { t: "cmd.result", id: "c-5", ok: true });
    r.afterSend(cmd, { t: "cmd.result", id: "c-5", ok: false, code: "internal" });
    expect(exits).toEqual([]);
  });

  it("is judged restartable only under a real systemd service: the Mac app, a bare terminal run, a stray INVOCATION_ID and non-Linux are not", () => {
    expect(canRestartSelf({ INVOCATION_ID: "abc", JOURNAL_STREAM: "8:1" }, "linux", 4242)).toBe(true);
    expect(canRestartSelf({ INVOCATION_ID: "abc", NOTIFY_SOCKET: "/run/systemd/notify" }, "linux", 4242)).toBe(true);
    expect(canRestartSelf({ INVOCATION_ID: "abc" }, "linux", 1)).toBe(true);
    expect(canRestartSelf({ INVOCATION_ID: "abc" }, "linux", 4242)).toBe(false); // an exported id in a shell, not a service
    expect(canRestartSelf({ JOURNAL_STREAM: "8:1" }, "linux", 1)).toBe(false);
    expect(canRestartSelf({}, "linux", 4242)).toBe(false);
    expect(canRestartSelf({ INVOCATION_ID: "abc", JOURNAL_STREAM: "8:1", WOLFPACK_EXIT_WITH_PARENT: "1" }, "linux", 1)).toBe(false);
    expect(canRestartSelf({ WOLFPACK_EXIT_WITH_PARENT: "1", WOLFPACK_SINGLE_MAC: "1", ELECTRON_RUN_AS_NODE: "1" }, "darwin", 1)).toBe(false);
  });
});

describe("key.set / key.remove", () => {
  function fakeKeys(result: { ok: true } | { ok: false; code: "rejected_key" | "bad_seal" | "replay" | "store_failed"; message?: string } = { ok: true }) {
    const calls: unknown[] = [];
    const h: KeyHandler = { set: async (a) => (calls.push(["set", a]), result), remove: async (a) => (calls.push(["remove", a]), result) };
    return { h, calls };
  }
  it("are not run until a KeyHandler is injected", async () => {
    const r = createCommandRunner();
    expect(await r.handle({ t: "cmd", id: "c-7", kind: "key.set", args: { slot: "anthropic" }, sealed: "S" })).toMatchObject({ ok: false, code: "internal" });
  });

  it("forward slot, sealed bytes, hostId and the command id to the handler and return ok", async () => {
    const { h, calls } = fakeKeys();
    const r = createCommandRunner({ keys: h, hostId: "box" });
    expect(await r.handle({ t: "cmd", id: "c-7", kind: "key.set", args: { slot: "anthropic" }, sealed: "SEALED" })).toEqual({
      t: "cmd.result",
      id: "c-7",
      ok: true,
    });
    expect(await r.handle({ t: "cmd", id: "c-8", kind: "key.remove", args: { slot: "anthropic" } })).toEqual({ t: "cmd.result", id: "c-8", ok: true });
    expect(calls).toEqual([
      ["set", { slot: "anthropic", sealed: "SEALED", hostId: "box", cmdId: "c-7" }],
      ["remove", { slot: "anthropic" }],
    ]);
  });

  it("pass the handler's refusal code through, and a key.set with no sealed bytes is bad_seal without calling it", async () => {
    const { h, calls } = fakeKeys({ ok: false, code: "replay", message: "seen before" });
    const r = createCommandRunner({ keys: h, hostId: "box" });
    expect(await r.handle({ t: "cmd", id: "c-9", kind: "key.set", args: { slot: "a" }, sealed: "S" })).toEqual({
      t: "cmd.result",
      id: "c-9",
      ok: false,
      code: "replay",
      message: "seen before",
    });
    calls.length = 0;
    expect(await r.handle({ t: "cmd", id: "c-10", kind: "key.set", args: { slot: "a" } })).toMatchObject({ ok: false, code: "bad_seal" });
    expect(calls).toEqual([]);
  });

  it("a throwing handler answers store_failed without echoing the error text", async () => {
    const r = createCommandRunner({
      keys: {
        set: async () => {
          throw new Error("disk said SEALEDSECRET");
        },
        remove: async () => ({ ok: true }),
      },
      hostId: "box",
    });
    const res = await r.handle({ t: "cmd", id: "c-11", kind: "key.set", args: { slot: "a" }, sealed: "S" });
    expect(res).toMatchObject({ ok: false, code: "store_failed" });
    expect(JSON.stringify(res)).not.toContain("SEALEDSECRET");
  });
});

describe("F3 command names (work-wolfpack-hsWKiSN, decision 0033)", () => {
  const cmd = (kind: string, args: unknown = {}): LinkCmd => ({ t: "cmd", id: "c-9", kind, args }) as LinkCmd;
  const ctl = () => ({ systemctl: async (argv: string[]) => (argv[0] === "show" ? { code: 0, stdout: "inactive\n" } : { code: 0, stdout: "" }) });

  it("update.apply runs the same updater as update.run", async () => {
    const r = createCommandRunner({ update: ctl() });
    expect(await r.handle(cmd("update.apply", {}))).toEqual({ t: "cmd.result", id: "c-9", ok: true, data: { unit: "wolfpack-auto-update-now.service" } });
    expect(r.supported()).toEqual(expect.arrayContaining(["update.run", "update.apply"]));
  });

  it("rotate and update.rollback answer a structured unsupported result, not a crash, and are not advertised", async () => {
    const r = createCommandRunner({ update: ctl() });
    for (const kind of ["rotate", "update.rollback"]) {
      expect(await r.handle(cmd(kind))).toMatchObject({ t: "cmd.result", id: "c-9", ok: false, code: "unsupported" });
      expect(r.supported()).not.toContain(kind);
    }
  });
});

describe("graduation.busy", () => {
  it("asks the wolf whether the item's thread runs, is advertised only with a checker, and answers a failure (not a throw) when the wolf cannot say", async () => {
    const r = createCommandRunner({
      graduation: {
        busy: async (wolf, workId) => (wolf === "alpha" && workId === "work-demo-aaaa111" ? { busy: true, reason: "a turn is in progress" } : { busy: false }),
      },
    });
    expect(r.supported()).toContain("graduation.busy");
    expect(createCommandRunner({}).supported()).not.toContain("graduation.busy");
    expect(await r.handle({ t: "cmd", id: "c-40", kind: "graduation.busy", args: { workId: "work-demo-aaaa111", wolf: "alpha" } })).toEqual({
      t: "cmd.result",
      id: "c-40",
      ok: true,
      data: { busy: true, reason: "a turn is in progress" },
    });
    const down = createCommandRunner({
      graduation: {
        busy: async () => {
          throw new Error("wolfd down");
        },
      },
    });
    expect(await down.handle({ t: "cmd", id: "c-41", kind: "graduation.busy", args: { workId: "work-demo-aaaa111", wolf: "alpha" } })).toMatchObject({
      ok: false,
      code: "internal",
    });
  });
});

describe("loop.run", () => {
  it("hands the run to the wolf and relays its answer, is advertised only with a runner, and answers unavailable (not a throw) when the wolf cannot take it", async () => {
    const r = createCommandRunner({
      loops: {
        run: async (wolf, a) =>
          wolf === "alpha" && a.whenBusy === "wait" ? { status: "busy" } : { status: "started", threadId: `alpha/loop-${a.workId}-${a.runId}` },
      },
    });
    expect(r.supported()).toContain("loop.run");
    expect(createCommandRunner({}).supported()).not.toContain("loop.run");
    const args = { workId: "work-demo-aaaa111", runId: "r1", wolf: "alpha", whenBusy: "wait" as const };
    expect(await r.handle({ t: "cmd", id: "c-50", kind: "loop.run", args })).toEqual({ t: "cmd.result", id: "c-50", ok: true, data: { status: "busy" } });
    const down = createCommandRunner({
      loops: {
        run: async () => {
          throw new Error("wolf alpha is not online");
        },
      },
    });
    expect(await down.handle({ t: "cmd", id: "c-51", kind: "loop.run", args })).toMatchObject({ ok: true, data: { status: "unavailable" } });
  });
});

describe("loop.draft", () => {
  it("hands the description to the wolf and relays the draft, is advertised only with a drafter, and fails (not throws) when the wolf cannot draft", async () => {
    const draft = { title: "Digest", prompt: "Summarise.", repeat: "0 8 * * *", whenBusy: "wait", ifOffline: "skip", durationMinutes: 30 } as const;
    const r = createCommandRunner({
      loops: {
        run: async () => ({ status: "busy" }),
        draft: async (wolf, a) => (wolf === "alpha" && a.domain === "demo" ? draft : Promise.reject(new Error("no"))),
      },
    });
    expect(r.supported()).toContain("loop.draft");
    expect(createCommandRunner({ loops: { run: async () => ({ status: "busy" }) } }).supported()).not.toContain("loop.draft");
    const args = { wolf: "alpha", domain: "demo", description: "a daily digest" };
    expect(await r.handle({ t: "cmd", id: "c-60", kind: "loop.draft", args })).toEqual({ t: "cmd.result", id: "c-60", ok: true, data: draft });
    expect(await r.handle({ t: "cmd", id: "c-61", kind: "loop.draft", args: { ...args, wolf: "beta" } })).toMatchObject({ ok: false, code: "internal" });
    const failing = createCommandRunner({
      loops: { run: async () => ({ status: "busy" }), draft: async () => Promise.reject(new Error("wolfd answered 502: draft failed: x")) },
    });
    expect(await failing.handle({ t: "cmd", id: "c-62", kind: "loop.draft", args })).toMatchObject({ ok: false, code: "internal", message: "draft failed: x" });
  });
});

describe("graduation.promote", () => {
  it("hands the item to the wolf, is advertised only with a promoter, and answers a failure (not a throw) when the wolf cannot take it", async () => {
    const r = createCommandRunner({
      graduation: {
        busy: async () => ({ busy: false }),
        promote: async (wolf, workId) => (wolf === "alpha" && workId === "work-demo-aaaa111" ? { status: "started" } : { status: "already" }),
      },
    });
    expect(r.supported()).toContain("graduation.promote");
    expect(createCommandRunner({ graduation: { busy: async () => ({ busy: false }) } }).supported()).not.toContain("graduation.promote");
    expect(await r.handle({ t: "cmd", id: "c-50", kind: "graduation.promote", args: { workId: "work-demo-aaaa111", wolf: "alpha" } })).toEqual({
      t: "cmd.result",
      id: "c-50",
      ok: true,
      data: { status: "started" },
    });
    const down = createCommandRunner({
      graduation: {
        busy: async () => ({ busy: false }),
        promote: async () => {
          throw new Error("wolfd down");
        },
      },
    });
    expect(await down.handle({ t: "cmd", id: "c-51", kind: "graduation.promote", args: { workId: "work-demo-aaaa111", wolf: "alpha" } })).toMatchObject({
      ok: false,
      code: "internal",
    });
  });
});

describe("observations.flush", () => {
  it("asks the wolf to flush the item, answers how many it pushed, and is advertised only when a flusher exists", async () => {
    const calls: [string, string][] = [];
    const r = createCommandRunner({ observations: { flush: async (wolf, workId) => (calls.push([wolf, workId]), { pushed: 3, pending: 0 }) } });
    expect(r.supported()).toContain("observations.flush");
    expect(createCommandRunner({}).supported()).not.toContain("observations.flush");
    const res = await r.handle({ t: "cmd", id: "c-30", kind: "observations.flush", args: { workId: "work-demo-aaaa111", wolf: "alpha" } });
    expect(res).toEqual({ t: "cmd.result", id: "c-30", ok: true, data: { pushed: 3, pending: 0 } });
    expect(calls).toEqual([["alpha", "work-demo-aaaa111"]]);
  });

  it("answers a failure (not a throw) when the wolf cannot flush", async () => {
    const r = createCommandRunner({
      observations: {
        flush: async () => {
          throw new Error("wolfd down");
        },
      },
    });
    expect(await r.handle({ t: "cmd", id: "c-31", kind: "observations.flush", args: { workId: "work-demo-aaaa111", wolf: "alpha" } })).toMatchObject({
      ok: false,
      code: "internal",
    });
  });
});

describe("key.uses", () => {
  it("is advertised only with a sidecar file and writes the provider's ticks there at 0600, keeping other providers", async () => {
    const file = join(tmp(), "keys.uses.json");
    expect(createCommandRunner({}).supported()).not.toContain("key.uses");
    const r = createCommandRunner({ keyUses: { file } });
    expect(r.supported()).toContain("key.uses");
    const run = (id: string, provider: string, uses: Record<string, boolean>) =>
      r.handle({ t: "cmd", id, kind: "key.uses", args: { provider, uses } } as LinkCmd);
    expect(await run("c-50", "anthropic", { chat: false })).toMatchObject({ ok: true });
    await run("c-51", "deepgram", { dictation: false });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ anthropic: { chat: false }, deepgram: { dictation: false } });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe("key.uses validation", () => {
  it("refuses an unknown provider, a use the provider lacks, a non-boolean and __proto__, and writes nothing", async () => {
    const file = join(tmp(), "keys.uses.json");
    const r = createCommandRunner({ keyUses: { file } });
    const run = (provider: unknown, uses: unknown) => r.handle({ t: "cmd", id: "c-70", kind: "key.uses", args: { provider, uses } } as LinkCmd);
    const bad = { ok: false, code: "invalid_args" };
    expect(await run("nope", { chat: false })).toMatchObject(bad);
    expect(await run("anthropic", { dictation: false })).toMatchObject(bad);
    expect(await run("anthropic", { chat: "no" })).toMatchObject(bad);
    expect(await run("anthropic", JSON.parse('{"__proto__": true}'))).toMatchObject(bad);
    expect(existsSync(file)).toBe(false);
  });
});

describe("key.uses without a key file yet", () => {
  it("creates the key home (0700) and stores the ticks there", async () => {
    const file = join(tmp(), "fresh-home", "keys.uses.json");
    const r = createCommandRunner({ keyUses: { file } });
    expect(await r.handle({ t: "cmd", id: "c-60", kind: "key.uses", args: { provider: "anthropic", uses: { memory: false } } } as LinkCmd)).toMatchObject({
      ok: true,
    });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ anthropic: { memory: false } });
    expect(statSync(join(file, "..")).mode & 0o777).toBe(0o700);
  });
});

describe("subscription.get / subscription.set (work-wolfpack-j5cXJoQ)", () => {
  const set = (args: unknown): LinkCmd => ({ t: "cmd", id: "c-40", kind: "subscription.set", args }) as LinkCmd;
  const get: LinkCmd = { t: "cmd", id: "c-41", kind: "subscription.get", args: {} };

  it("writes {schema:1, channel, mode} atomically, group-writable 0664, and reads it back", async () => {
    const d = tmp();
    const file = join(d, "subscription.json");
    const r = createCommandRunner({ subscription: { file } });
    expect(r.supported()).toEqual(expect.arrayContaining(["subscription.get", "subscription.set"]));
    expect(await r.handle(get)).toEqual({ t: "cmd.result", id: "c-41", ok: true, data: { exists: false, channel: "stable", mode: "button", components: {} } });
    writeFileSync(file, `${JSON.stringify({ schema: 1, channel: "stable", mode: "off" })}\n`);
    expect(await r.handle(set({ channel: "main", mode: "auto" }))).toEqual({
      t: "cmd.result",
      id: "c-40",
      ok: true,
      data: { channel: "main", mode: "auto", components: {} },
    });
    expect(await r.handle(get)).toMatchObject({ ok: true, data: { channel: "main", mode: "auto", components: {} } });
    expect(statSync(file).mode & 0o777).toBe(0o664);
    expect(readdirSync(d)).toEqual(["subscription.json"]); // no temp file left behind
    expect(await r.handle(get)).toMatchObject({ ok: true, data: { exists: true, channel: "main", mode: "auto" } });
  });

  it("keeps saved per-component modes when a save omits them, clears them with {}, and rejects an unknown component (read back through get)", async () => {
    const d = tmp();
    const file = join(d, "subscription.json");
    const r = createCommandRunner({ subscription: { file } });
    const components = { console: "auto", hubd: "off" };
    expect(await r.handle(get)).toMatchObject({ ok: true, data: { components: {} } });
    expect(await r.handle(set({ channel: "stable", mode: "button", components }))).toMatchObject({
      ok: true,
      data: { channel: "stable", mode: "button", components },
    });
    expect(await r.handle(get)).toMatchObject({ ok: true, data: { components } });
    // A channel-only save (older console, or the channel select) must not wipe the overrides.
    expect(await r.handle(set({ channel: "main", mode: "button" }))).toMatchObject({ ok: true, data: { channel: "main", components } });
    expect(await r.handle(get)).toMatchObject({ ok: true, data: { channel: "main", components } });
    expect(await r.handle(set({ channel: "main", mode: "button", components: { nginx: "auto" } }))).toMatchObject({ ok: false, code: "invalid_args" });
    expect(await r.handle(set({ channel: "main", mode: "button", components: {} }))).toMatchObject({ ok: true, data: { components: {} } });
    expect(await r.handle(get)).toMatchObject({ ok: true, data: { components: {} } });
  });

  it("keeps the stored mode when a save omits it (a channel-only save must not turn auto off)", async () => {
    const d = tmp();
    const file = join(d, "subscription.json");
    writeFileSync(file, `${JSON.stringify({ schema: 1, channel: "stable", mode: "auto" })}\n`);
    const r = createCommandRunner({ subscription: { file } });
    expect(await r.handle(set({ channel: "main" }))).toMatchObject({ ok: true, data: { channel: "main", mode: "auto" } });
    expect(await r.handle(get)).toMatchObject({ ok: true, data: { channel: "main", mode: "auto" } });
  });

  it("rejects a bad channel or mode without touching the file", async () => {
    const d = tmp();
    const file = join(d, "subscription.json");
    writeFileSync(file, "keep");
    const r = createCommandRunner({ subscription: { file } });
    expect(await r.handle(set({ channel: "beta", mode: "auto" }))).toMatchObject({ ok: false, code: "invalid_args" });
    expect(await r.handle(set({ channel: "main", mode: "sometimes" }))).toMatchObject({ ok: false, code: "invalid_args" });
    expect(readFileSync(file, "utf8")).toBe("keep");
  });

  it("answers not_managed, creating nothing, when the subscription directory does not exist; without a file option it is not advertised", async () => {
    const d = tmp();
    const file = join(d, "missing", "subscription.json");
    const r = createCommandRunner({ subscription: { file } });
    expect(await r.handle(set({ channel: "main", mode: "auto" }))).toMatchObject({
      ok: false,
      code: "not_managed",
      message: "updates are not managed on this machine",
    });
    expect(await r.handle(get)).toMatchObject({ ok: false, code: "not_managed" });
    expect(readdirSync(d)).toEqual([]);
    expect(createCommandRunner({}).supported()).not.toContain("subscription.set");
  });
});

describe("update.run / update.rollback with the bundle updater", () => {
  const upd = (over: Partial<Updater> = {}): Updater =>
    ({
      run: () => ({ ok: true, started: true }),
      rollback: () => ({ ok: true, started: true }),
      done: async () => {},
      init: () => null,
      resume: async () => {},
      status: () => undefined,
      runningVersion: () => null,
      isSource: () => false,
      ...over,
    }) as Updater;
  const cmd = (kind: string, args: unknown = {}): LinkCmd => ({ t: "cmd", id: "c-90", kind, args }) as LinkCmd;

  it("advertises update.run and update.rollback (not update.apply) and answers update_busy while a job runs", async () => {
    const r = createCommandRunner({ updater: upd({ run: () => ({ ok: false, code: "update_busy", message: "an update is already running" }) }) });
    expect(r.supported()).toEqual(expect.arrayContaining(["update.run", "update.rollback"]));
    expect(r.supported()).not.toContain("update.apply");
    expect(await r.handle(cmd("update.run"))).toMatchObject({ ok: false, code: "update_busy" });
  });

  it("the root-unit path rejects channel and force instead of ignoring them", async () => {
    const r = createCommandRunner({ update: { systemctl: async () => ({ code: 0, stdout: "" }) } });
    expect(await r.handle(cmd("update.run", { channel: "main" }))).toMatchObject({ ok: false, code: "unsupported" });
    expect(await r.handle(cmd("update.run", { force: true }))).toMatchObject({ ok: false, code: "unsupported" });
  });

  it("root host: update.run refuses while a wolf runs, then writes the strict request and starts only the run oneshot", async () => {
    const dir = tmp();
    const calls: string[][] = [];
    let idle = false;
    const r = createCommandRunner({
      rootUpdate: {
        systemctl: async (a) => (calls.push(a), { code: 0, stdout: "inactive\n" }),
        stateDir: dir,
        channel: () => "stable",
        wolvesIdle: async () => idle,
      },
    });
    expect(await r.handle(cmd("update.run", {}))).toMatchObject({ ok: false, code: "update_busy" });
    expect(existsSync(join(dir, "update-request.json"))).toBe(false);
    idle = true;
    expect(await r.handle(cmd("update.run", { channel: "main", force: false }))).toMatchObject({ ok: true });
    expect(JSON.parse(readFileSync(join(dir, "update-request.json"), "utf8"))).toEqual({ channel: "main", force: false, clearFailed: false });
    expect(calls.at(-1)).toEqual(["--no-ask-password", "--no-block", "start", "wolfpack-update@run.service"]);
    expect(await r.handle(cmd("update.run", { channel: "nightly" }))).toMatchObject({ ok: false, code: "invalid_args" });
  });

  it("the polkit rule lets workerd-wolves start only the run and rollback oneshot instances", () => {
    const src = readFileSync(join(import.meta.dirname, "..", "..", "..", "..", "deploy", "auto-update", "50-workerd-wolves.rules"), "utf8");
    const rules: Array<(a: unknown, s: unknown) => unknown> = [];
    new Function("polkit", src)({ Result: { YES: "yes" }, addRule: (f: (a: unknown, s: unknown) => unknown) => rules.push(f) });
    const ok = (unit: string, verb = "start", user = "workerd-wolves") =>
      rules.some((f) => f({ id: "org.freedesktop.systemd1.manage-units", lookup: (k: string) => (k === "unit" ? unit : verb) }, { user }) === "yes");
    expect(ok("wolfpack-update@run.service") && ok("wolfpack-update@rollback.service")).toBe(true);
    expect(
      ok("wolfpack-update@evil.service") ||
        ok("wolfpack-update@.service") ||
        ok("wolfpack-update@run.service", "stop") ||
        ok("wolfpack-update@run.service", "start", "someone"),
    ).toBe(false);
  });
});
