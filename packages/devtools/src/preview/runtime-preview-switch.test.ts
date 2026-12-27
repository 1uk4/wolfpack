import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script
import { runSwitch } from "./runtime-preview-switch.mjs";

let tmp: string, stateFile: string, plist: string;
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rtsw-")));
  stateFile = path.join(tmp, "state.json");
  plist = path.join(tmp, "stack.plist");
  fs.writeFileSync(stateFile, JSON.stringify({ previewRef: "feat/x", phase: "switching" }));
  fs.writeFileSync(plist, "<plist/>");
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** launchctl, sleep and health are stubs; `bootstrapResults` is consumed one per bootstrap call (then repeats the last). */
type Json = unknown;
type Local = { keepConsole?: boolean; port: string; home: string; userDataRoot: string; runtimeDir: string; node: string };
const sw = (
  o: {
    bootstrapResults?: number[];
    healthy?: boolean;
    okPhase?: string;
    clear?: boolean;
    deep?: { consoleUrl: string; fetchJson: (url: string) => Promise<Json>; rollback: () => Promise<boolean> };
    local?: Local;
    portFree?: boolean;
  } = {},
) => {
  const full: string[][] = [];
  const calls: string[] = [];
  const logs: string[] = [];
  const results = [...(o.bootstrapResults ?? [0])];
  const launchctl = (...args: string[]) => {
    calls.push(args[0]);
    full.push(args);
    if (args[0] === "bootstrap") return results.length > 1 ? results.shift() : results[0];
    return 0;
  };
  const run = () =>
    runSwitch({
      stateFile,
      plist,
      label: "com.wolfpack.stack",
      port: "7141",
      okPhase: o.okPhase ?? "running",
      clear: o.clear ?? false,
      uid: 501,
      launchctl,
      sleep: async () => {},
      health: async () => o.healthy ?? true,
      log: (m: string) => logs.push(m),
      ...(o.deep ? { deep: { consoleUrl: o.deep.consoleUrl }, fetchJson: o.deep.fetchJson, rollback: o.deep.rollback } : {}),
      ...(o.local ? { localConsole: o.local } : {}),
      portFree: async () => o.portFree ?? true,
    });
  return { calls, logs, run, full };
};
/** v1 answers through the console's proxy (GET /v1/wolves, GET /v1/threads); anything else is a route the shell does not serve. */
const realConsole = async (url: string): Promise<Json> => {
  if (url.endsWith("/v1/wolves")) return { wolves: [{ id: "ddkyhT", name: "howler", host: "local", status: "busy", librarian: false, kbReadable: true }] };
  if (url.endsWith("/v1/threads")) return { threads: [{ id: "howler/home", wolf: "howler", kind: "home", title: "Home" }] };
  throw new Error(`${url} answered 404`);
};
const state = () => JSON.parse(fs.readFileSync(stateFile, "utf8"));
const phase = () => JSON.parse(fs.readFileSync(stateFile, "utf8")).phase;

describe("runtime-preview-switch", () => {
  it("a missing plist aborts before bootout, so nothing is stopped", async () => {
    fs.rmSync(plist);
    const s = sw();
    expect(await s.run()).toBe(1);
    expect(s.calls).toEqual([]);
    expect(phase()).toBe("plist-missing");
    expect(s.logs.join("\n")).toContain(plist);
  });

  it("retries bootstrap after launchd was slow to unload, then reports running", async () => {
    const s = sw({ bootstrapResults: [5, 5, 0] });
    expect(await s.run()).toBe(0);
    expect(s.calls).toEqual(["bootout", "bootstrap", "bootstrap", "bootstrap"]);
    expect(phase()).toBe("running");
    expect(typeof state().stackStartedAt).toBe("string"); // `status` compares it with the last backend rebuild
  });

  it("when bootstrap never works it records stack-down and logs the recovery command", async () => {
    const s = sw({ bootstrapResults: [5] });
    expect(await s.run()).toBe(1);
    expect(s.calls.filter((c) => c === "bootstrap")).toHaveLength(5);
    expect(phase()).toBe("stack-down");
    const out = s.logs.join("\n");
    expect(out).toContain(`launchctl bootstrap gui/501 ${plist}`);
    expect(out).toContain("Manual way back");
  });

  it("for a worktree preview the manual way back restores the saved plist and never mentions the runtime checkout", async () => {
    fs.writeFileSync(stateFile, JSON.stringify({ previewRef: "feat/x", mode: "worktree", phase: "switching" }));
    const s = sw({ bootstrapResults: [5] });
    await s.run();
    const out = s.logs.join("\n");
    expect(out).toContain(
      "cp ~/.wolfpack/preview/stack.plist.orig ~/Library/LaunchAgents/com.wolfpack.stack.plist && launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.wolfpack.stack.plist",
    );
    expect(out).not.toContain("git checkout stable");
  });

  it("healthz never answering after a good bootstrap is unhealthy, and the stack stays bootstrapped", async () => {
    const s = sw({ healthy: false });
    expect(await s.run()).toBe(1);
    expect(phase()).toBe("unhealthy");
    expect(s.calls).toEqual(["bootout", "bootstrap"]); // no second bootout: the stack was left up
  });

  it("clear removes the state file once healthy", async () => {
    const s = sw({ clear: true });
    expect(await s.run()).toBe(0);
    expect(fs.existsSync(stateFile)).toBe(false);
  });

  describe("deep health", () => {
    const good = realConsole;
    const deep = (fetchJson: (u: string) => Promise<Json>, rollback = async () => true) => ({ consoleUrl: "http://127.0.0.1:3230", fetchJson, rollback });

    it("a console that lists a wolf and a chat list passes and ends in the ok phase", async () => {
      const s = sw({ deep: deep(good) });
      expect(await s.run()).toBe(0);
      expect(phase()).toBe("running");
    });

    it("an empty wolf list rolls back: rollback runs, the stack restarts, and the state ends rolled-back with the reason", async () => {
      let rolled = 0;
      const s = sw({
        deep: deep(
          async (u) => (u.endsWith("/v1/wolves") ? { wolves: [] } : { threads: [] }),
          async () => (rolled++, true),
        ),
      });
      expect(await s.run()).toBe(1);
      expect(rolled).toBe(1);
      expect(s.calls).toEqual(["bootout", "bootstrap", "bootout", "bootstrap"]);
      expect(state()).toMatchObject({ phase: "rolled-back", reason: expect.stringContaining("/v1/wolves") });
    });

    it("a rollback that fails ends stack-down with the manual way back", async () => {
      const s = sw({
        deep: deep(
          async () => {
            throw new Error("down");
          },
          async () => false,
        ),
      });
      expect(await s.run()).toBe(1);
      expect(phase()).toBe("stack-down");
      const out = s.logs.join("\n");
      expect(out).toContain("Manual way back");
      expect(out).toContain("still running the preview build");
      expect(out).not.toContain("Recover with: launchctl bootstrap");
    });

    it("a console that is down while wolfd answers is reported as such, and still rolls back", async () => {
      const s = sw({
        deep: deep(async (u) => {
          if (u.includes("3230")) throw new Error("ECONNREFUSED");
          return { wolves: [{ name: "w" }] };
        }),
      });
      expect(await s.run()).toBe(1);
      expect(state()).toMatchObject({ phase: "rolled-back", reason: expect.stringContaining("wolfd answers") });
    });
  });

  describe("local console and app pointing", () => {
    let local: Local, ud: string;
    const read = (name: string) => JSON.parse(fs.readFileSync(path.join(ud, name, "console.json"), "utf8"));
    const okDeep = (rollback = async () => true) => ({
      consoleUrl: "http://127.0.0.1:3230",
      fetchJson: realConsole,
      rollback,
    });
    beforeEach(() => {
      ud = path.join(tmp, "Application Support");
      const out = path.join(tmp, "rt", "apps", "console", "static-shell", "out");
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, "index.html"), "<html></html>");
      fs.mkdirSync(path.join(ud, "Wolfpack Console"), { recursive: true });
      fs.writeFileSync(path.join(ud, "Wolfpack Console", "console.json"), JSON.stringify({ consoleUrl: "https://my-hub.example", theme: "dark" }));
      local = { port: "3230", home: path.join(tmp, "home"), userDataRoot: ud, runtimeDir: path.join(tmp, "rt"), node: "/usr/bin/node" };
    });

    /** An old preview pointed the app at the local console: console.json holds the preview url, with a backup of the original. */
    const pointOld = (withRecord: boolean) => {
      const file = path.join(ud, "Wolfpack Console", "console.json");
      fs.copyFileSync(file, `${file}.preview-backup`);
      fs.writeFileSync(file, JSON.stringify({ consoleUrl: "http://127.0.0.1:3230", theme: "dark" }));
      if (withRecord) fs.writeFileSync(stateFile, JSON.stringify({ ...state(), apps: [{ file, fileExisted: true, previous: "https://my-hub.example" }] }));
    };

    it("a good switch serves the preview console under launchd and leaves the app's console.json alone", async () => {
      const s = sw({ deep: okDeep(), local });
      expect(await s.run()).toBe(0);
      const plistPath = path.join(local.home, "Library", "LaunchAgents", "com.wolfpack.preview-console.plist");
      const text = fs.readFileSync(plistPath, "utf8");
      expect(text).toContain("<string>http://127.0.0.1:7141</string>");
      expect(text).toContain("runtime-preview-shell.mjs</string><string>static</string><string>3230</string>");
      expect(text).toContain("apps/console/static-shell/out");
      expect(s.full).toContainEqual(["bootstrap", `gui/501`, plistPath]);
      expect(read("Wolfpack Console")).toEqual({ consoleUrl: "https://my-hub.example", theme: "dark" });
      expect(s.logs.join("\n")).not.toContain("reopen");
    });

    it("off stops the console and still undoes an old pointing recorded in the state", async () => {
      pointOld(true);
      const off = sw({ clear: true, local });
      expect(await off.run()).toBe(0);
      expect(read("Wolfpack Console")).toEqual({ consoleUrl: "https://my-hub.example", theme: "dark" });
      expect(off.full).toContainEqual(["bootout", "gui/501/com.wolfpack.preview-console"]);
    });

    it("with a dev console active (keepConsole) a ref switch neither starts nor stops the console", async () => {
      const s = sw({ deep: okDeep(), local: { ...local, keepConsole: true } });
      expect(await s.run()).toBe(0);
      expect(s.full.some((a) => String(a[1] ?? "").includes("preview-console") || String(a[2] ?? "").includes("preview-console"))).toBe(false);
      expect(read("Wolfpack Console")).toEqual({ consoleUrl: "https://my-hub.example", theme: "dark" });
    });

    it("a failed deep check stops the console before rolling back and leaves console.json untouched", async () => {
      const s = sw({ deep: { ...okDeep(), fetchJson: async () => ({ wolves: [] }) }, local });
      expect(await s.run()).toBe(1);
      expect(read("Wolfpack Console")).toEqual({ consoleUrl: "https://my-hub.example", theme: "dark" });
      expect(s.full).toContainEqual(["bootout", "gui/501/com.wolfpack.preview-console"]);
      expect(phase()).toBe("rolled-back");
    });

    it("off after an old crash between pointing the files and writing state restores the original from the backup", async () => {
      pointOld(false);
      expect(await sw({ clear: true, local }).run()).toBe(0);
      expect(read("Wolfpack Console")).toEqual({ consoleUrl: "https://my-hub.example", theme: "dark" });
    });

    it("a busy console port fails the preview with the reason, starts no console and rolls back", async () => {
      const s = sw({ deep: okDeep(), local, portFree: false });
      expect(await s.run()).toBe(1);
      expect(state()).toMatchObject({ phase: "rolled-back", reason: expect.stringContaining("3230") });
      expect(s.full.some((a) => a[0] === "bootstrap" && String(a[2]).includes("preview-console"))).toBe(false);
      expect(read("Wolfpack Console").consoleUrl).toBe("https://my-hub.example");
    });

    it("healthz never answering on off still stops the console and restores an old pointing", async () => {
      pointOld(true);
      const off = sw({ clear: true, local, healthy: false });
      expect(await off.run()).toBe(1);
      expect(read("Wolfpack Console").consoleUrl).toBe("https://my-hub.example");
      expect(off.full).toContainEqual(["bootout", "gui/501/com.wolfpack.preview-console"]);
    });
  });
});
