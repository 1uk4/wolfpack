import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CliError } from "../cli/errors.js";
import { join, type JoinDeps, type RunResult } from "./join.js";

function setup(
  platform: NodeJS.Platform,
  opts: { reachable?: boolean; pairStatus?: number; tokenRejected?: boolean; noHostId?: boolean; fail?: string[] } = {},
) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "join-"));
  const bundle = path.join(home, "bundle");
  fs.mkdirSync(bundle);
  fs.writeFileSync(path.join(bundle, "workerd.mjs"), "");
  const calls: string[] = [];
  const envs: (NodeJS.ProcessEnv | undefined)[] = [];
  const logs: string[] = [];
  const cfg = path.join(home, "state", "workerd");
  const deps: JoinDeps = {
    platform,
    home,
    env: { PATH: "/usr/bin", WORKERD_CONFIG_DIR: cfg, XDG_RUNTIME_DIR: "/run/user/501" },
    runUserRoot: path.join(home, "run-user"),
    uid: 501,
    user: "me",
    node: "/n/node",
    fetch: (async (url: string) => {
      if (opts.reachable === false) throw new TypeError("fetch failed");
      if (String(url).endsWith("/v1/link") && opts.tokenRejected) return new Response("no", { status: 401 });
      return new Response("{}");
    }) as typeof fetch,
    run: (cmd, args, env): RunResult => {
      if (cmd === "systemctl") envs.push(env);
      const line = [cmd, ...args].join(" ");
      calls.push(line);
      if (opts.fail?.some((f) => line.includes(f))) return { status: 1, stdout: "", stderr: "boom" };
      if (args.includes("pair")) {
        if (opts.pairStatus) return { status: opts.pairStatus, stdout: "", stderr: "pairing failed (401): bad code" };
        fs.mkdirSync(cfg, { recursive: true });
        fs.writeFileSync(
          path.join(cfg, "hub.json"),
          JSON.stringify({ hubUrl: args[args.indexOf("pair") + 1], token: "t", ...(opts.noHostId ? {} : { hostId: "h" }) }),
        );
      }
      return { status: 0, stdout: "ok", stderr: "" };
    },
    log: (m) => logs.push(m),
    defaultWorkerd: () => path.join(bundle, "workerd.mjs"),
  };
  return { home, cfg, deps, calls, logs, envs };
}

const UNIT = ".config/systemd/user/wolfpack-workerd.service";

describe("wolfpack join", () => {
  it("fails with the Tailscale hint when the hub is unreachable, before pairing", async () => {
    const s = setup("linux", { reachable: false });
    const err = await join({ hub: "https://hub.ts.net", code: "c" }, s.deps).catch((e) => e);
    expect(err).toBeInstanceOf(CliError);
    expect(err.message).toContain("cannot reach the hub at https://hub.ts.net");
    expect(err.message).toContain("tailscale up");
    expect(s.calls).toEqual([]);
  });

  it("pairs, creates a private key file and starts a systemd user unit that passes --key-file", async () => {
    const s = setup("linux");
    await join({ hub: "https://hub.ts.net/", code: "machine:abc" }, s.deps);
    expect(s.calls[0]).toMatch(/^\/n\/node .*workerd\.mjs pair https:\/\/hub\.ts\.net machine:abc$/);
    expect(s.calls).toContain("systemctl --user enable --now wolfpack-workerd.service");
    expect(s.calls.indexOf("systemctl --user daemon-reload")).toBeGreaterThan(-1);
    expect(s.calls.indexOf("systemctl --user daemon-reload")).toBeLessThan(s.calls.indexOf("systemctl --user enable --now wolfpack-workerd.service"));
    expect(s.calls).toContain("loginctl enable-linger me");
    const unit = fs.readFileSync(path.join(s.home, UNIT), "utf8");
    expect(unit).toContain(`"--key-file" "${s.cfg}/keys.env"`);
    expect(unit).toContain(`"--wolves" "${s.home}/wolves/local"`);
    expect(unit).toContain("WantedBy=default.target");
    expect(fs.statSync(path.join(s.cfg, "keys.env")).mode & 0o777).toBe(0o600);
    expect(fs.statSync(s.cfg).mode & 0o777).toBe(0o700);
  });

  it("ends a successful join with the owner-side command to add a wolf, naming the paired machine", async () => {
    const s = setup("linux");
    await join({ hub: "https://hub.ts.net", code: "c" }, s.deps);
    expect(s.logs.at(-1)).toContain("Next: add a wolf to this machine from an owner device: wolfpack wolf add <name> --machine h");
  });

  it("prints no Next line when hub.json has no hostId", async () => {
    const s = setup("linux", { noHostId: true });
    await join({ hub: "https://hub.ts.net", code: "c" }, s.deps);
    expect(s.logs.join("\n")).not.toContain("Next:");
  });

  it("runs workerd in hub-KB mode, and turns on wolf.yaml regeneration only on a fresh machine", async () => {
    const fresh = setup("linux");
    await join({ hub: "https://hub.ts.net", code: "c" }, fresh.deps);
    const unit = fs.readFileSync(path.join(fresh.home, UNIT), "utf8");
    expect(unit).toContain('Environment="WOLFPACK_HUB_KB=1"');
    expect(unit).toContain('Environment="WORKERD_GENERATE_WOLF_YAML=1"');
    // a re-run keeps it, even now that the wolves dir has a wolf
    fs.mkdirSync(path.join(fresh.home, "wolves", "local", "howler"), { recursive: true });
    await join({ hub: "https://hub.ts.net", code: "c" }, fresh.deps);
    expect(fs.readFileSync(path.join(fresh.home, UNIT), "utf8")).toContain("WORKERD_GENERATE_WOLF_YAML=1");

    const used = setup("linux");
    fs.mkdirSync(path.join(used.home, "wolves", "local", "bear"), { recursive: true });
    await join({ hub: "https://hub.ts.net", code: "c" }, used.deps);
    const kept = fs.readFileSync(path.join(used.home, UNIT), "utf8");
    expect(kept).not.toContain("WOLFPACK_HUB_KB");
    expect(kept).not.toContain("WORKERD_GENERATE_WOLF_YAML");

    const mac = setup("darwin");
    await join({ hub: "https://hub.ts.net", code: "c" }, mac.deps);
    const plist = fs.readFileSync(path.join(mac.home, "Library/LaunchAgents/com.wolfpack.workerd.plist"), "utf8");
    expect(plist).toContain("<key>WOLFPACK_HUB_KB</key><string>1</string>");
    expect(plist).toContain("<key>WORKERD_GENERATE_WOLF_YAML</key><string>1</string>");
  });

  it("re-running keeps the pairing and does not redeem the code again", async () => {
    const s = setup("linux");
    await join({ hub: "https://hub.ts.net", code: "c1" }, s.deps);
    s.calls.length = 0;
    await join({ hub: "https://hub.ts.net", code: "c1" }, s.deps);
    expect(s.calls.some((c) => c.includes(" pair "))).toBe(false);
    expect(s.logs.join("\n")).toContain("already paired");
  });

  it("reports a rejected pairing code", async () => {
    const s = setup("linux", { pairStatus: 1 });
    await expect(join({ hub: "https://hub.ts.net", code: "bad" }, s.deps)).rejects.toThrow(/pairing failed.*bad code/);
  });

  it("writes a launchd LaunchAgent and bootstraps it on macOS", async () => {
    const s = setup("darwin");
    await join({ hub: "https://hub.ts.net", code: "c" }, s.deps);
    const plistPath = path.join(s.home, "Library", "LaunchAgents", "com.wolfpack.workerd.plist");
    expect(s.calls).toContain(`launchctl bootstrap gui/501 ${plistPath}`);
    const plist = fs.readFileSync(plistPath, "utf8");
    expect(plist).toContain("<string>--key-file</string>");
    expect(plist).toContain("<key>RunAtLoad</key><true/>");
  });

  it("--no-start writes the unit but runs no systemctl", async () => {
    const s = setup("linux");
    await join({ hub: "https://hub.ts.net", code: "c", noStart: true }, s.deps);
    expect(fs.existsSync(path.join(s.home, UNIT))).toBe(true);
    expect(s.calls.filter((c) => c.startsWith("systemctl"))).toEqual([]);
    expect(s.logs.join("\n")).toContain("not started");
  });

  it("explains a failing systemctl --user", async () => {
    const s = setup("linux", { fail: ["enable --now"] });
    await expect(join({ hub: "https://hub.ts.net", code: "c" }, s.deps)).rejects.toThrow(/systemctl --user failed: boom[\s\S]*systemd user session/);
  });

  it("fails when the service is not active after the start", async () => {
    const s = setup("linux", { fail: ["is-active"] });
    await expect(join({ hub: "https://hub.ts.net", code: "c" }, s.deps)).rejects.toThrow(/did not start[\s\S]*journalctl/);
  });

  it("reaches the user service from a shell without a session by pointing systemctl at the lingering runtime dir and bus", async () => {
    const s = setup("linux");
    delete s.deps.env.XDG_RUNTIME_DIR;
    const dir = path.join(s.home, "run-user", "501");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "bus"), "");
    await join({ hub: "https://hub.ts.net", code: "c" }, s.deps);
    expect(s.envs.length).toBeGreaterThan(0);
    for (const env of s.envs) expect([env?.XDG_RUNTIME_DIR, env?.DBUS_SESSION_BUS_ADDRESS]).toEqual([dir, `unix:path=${dir}/bus`]);
  });

  it("gives the commands to run, one per line, when there is no user runtime dir at all", async () => {
    const s = setup("linux");
    delete s.deps.env.XDG_RUNTIME_DIR;
    const err = await join({ hub: "https://hub.ts.net", code: "c" }, s.deps).catch((e: Error) => e);
    const at = `XDG_RUNTIME_DIR=${path.join(s.home, "run-user", "501")} systemctl --user`;
    expect((err as Error).message.split("\n")).toEqual(
      expect.arrayContaining(["sudo loginctl enable-linger me", `${at} daemon-reload`, `${at} enable --now wolfpack-workerd`]),
    );
    expect(s.calls.filter((c) => c.startsWith("systemctl"))).toEqual([]);
  });

  it("retries on the lingering runtime dir when the shell's own XDG_RUNTIME_DIR does not reach systemd", async () => {
    const s = setup("linux");
    s.deps.env.XDG_RUNTIME_DIR = "/stale";
    const dir = path.join(s.home, "run-user", "501");
    fs.mkdirSync(dir, { recursive: true });
    const run = s.deps.run;
    s.deps.run = (cmd, args, env) => (cmd === "systemctl" && env?.XDG_RUNTIME_DIR !== dir ? { status: 1, stdout: "", stderr: "no bus" } : run(cmd, args, env));
    await join({ hub: "https://hub.ts.net", code: "c" }, s.deps);
    expect(s.calls).toContain("systemctl --user is-active wolfpack-workerd.service");
  });

  it.each(["enable --now", "is-active"])("gives the exact commands when %s still fails", async (step) => {
    const s = setup("linux", { fail: [step] });
    const err = (await join({ hub: "https://hub.ts.net", code: "c" }, s.deps).catch((e: Error) => e)) as Error;
    const at = `XDG_RUNTIME_DIR=${path.join(s.home, "run-user", "501")} systemctl --user`;
    expect(err.message.split("\n")).toEqual(
      expect.arrayContaining(["sudo loginctl enable-linger me", `${at} daemon-reload`, `${at} enable --now wolfpack-workerd`]),
    );
  });

  it("enables linger first, so a runtime dir that linger creates is used", async () => {
    const s = setup("linux");
    delete s.deps.env.XDG_RUNTIME_DIR;
    const run = s.deps.run;
    s.deps.run = (cmd, args, env) => {
      if (cmd === "loginctl") fs.mkdirSync(path.join(s.home, "run-user", "501"), { recursive: true });
      return run(cmd, args, env);
    };
    await join({ hub: "https://hub.ts.net", code: "c" }, s.deps);
    expect(s.calls).toContain("systemctl --user is-active wolfpack-workerd.service");
  });

  it("only notes (does not fail) when linger cannot be enabled", async () => {
    const s = setup("linux", { fail: ["enable-linger"] });
    await join({ hub: "https://hub.ts.net", code: "c" }, s.deps);
    expect(s.logs.join("\n")).toContain("sudo loginctl enable-linger me");
  });

  it("re-pairs with the code for a different hub, and keeps the key file on re-run", async () => {
    const s = setup("linux");
    await join({ hub: "https://hub.ts.net", code: "c1" }, s.deps);
    fs.writeFileSync(path.join(s.cfg, "keys.env"), "ANTHROPIC_API_KEY=secret\n");
    s.calls.length = 0;
    await join({ hub: "https://other.ts.net", code: "c2" }, s.deps);
    expect(s.calls.some((c) => c.endsWith("pair https://other.ts.net c2"))).toBe(true);
    expect(fs.readFileSync(path.join(s.cfg, "keys.env"), "utf8")).toBe("ANTHROPIC_API_KEY=secret\n");
    expect(fs.statSync(path.join(s.cfg, "keys.env")).mode & 0o777).toBe(0o600);
  });

  it("re-pairs when the hub rejects the saved token", async () => {
    const s = setup("linux", { tokenRejected: true });
    fs.mkdirSync(s.cfg, { recursive: true });
    fs.writeFileSync(path.join(s.cfg, "hub.json"), JSON.stringify({ hubUrl: "https://hub.ts.net", token: "old", hostId: "h" }));
    await join({ hub: "https://hub.ts.net", code: "fresh" }, s.deps);
    expect(s.calls.some((c) => c.endsWith("pair https://hub.ts.net fresh"))).toBe(true);
    expect(s.logs.join("\n")).toContain("rejected");
  });

  it("escapes % and $ in the systemd unit and xml in the plist", async () => {
    const s = setup("linux");
    await join({ hub: "https://hub.ts.net", code: "c", wolvesDir: path.join(s.home, "100%/$HOME/a&b") }, s.deps);
    const unit = fs.readFileSync(path.join(s.home, UNIT), "utf8");
    expect(unit).toContain(`"${s.home}/100%%/$$HOME/a&b"`);
    expect(unit).toContain("Restart=on-failure");
    expect(unit).toContain('Environment="HOME=');
    const m = setup("darwin");
    await join({ hub: "https://hub.ts.net", code: "c", wolvesDir: path.join(m.home, "a&b") }, m.deps);
    expect(fs.readFileSync(path.join(m.home, "Library", "LaunchAgents", "com.wolfpack.workerd.plist"), "utf8")).toContain(`${m.home}/a&amp;b`);
  });
});

describe("the unit's workerd path", () => {
  const execStart = (home: string) =>
    fs
      .readFileSync(path.join(home, UNIT), "utf8")
      .split("\n")
      .find((l) => l.startsWith("ExecStart=")) ?? "";
  const fileAt = (p: string) => (fs.mkdirSync(path.dirname(p), { recursive: true }), fs.writeFileSync(p, ""), p);

  it("runs through the wolfpack symlink when the bundle path is the active versions/<v>", async () => {
    const s = setup("linux");
    const root = path.join(s.home, "root");
    const real = fileAt(path.join(root, "versions", "0.2.5", "workerd.mjs"));
    fs.symlinkSync("versions/0.2.5", path.join(root, "wolfpack"));
    await join({ hub: "https://hub.ts.net", code: "c", workerd: real }, s.deps);
    expect(execStart(s.home)).toContain(`"${path.join(root, "wolfpack", "workerd.mjs")}"`);
  });

  it("keeps a source-checkout path, and a versions/<v> path that no wolfpack symlink points at", async () => {
    const s = setup("linux");
    const src = fileAt(path.join(s.home, "checkout", "dist", "workerd.mjs"));
    await join({ hub: "https://hub.ts.net", code: "c", workerd: src }, s.deps);
    expect(execStart(s.home)).toContain(`"${src}"`);
    const t = setup("linux");
    const orphan = fileAt(path.join(t.home, "root", "versions", "0.2.5", "workerd.mjs"));
    fs.symlinkSync("versions/0.2.6", path.join(t.home, "root", "wolfpack")); // points at another version
    await join({ hub: "https://hub.ts.net", code: "c", workerd: orphan }, t.deps);
    expect(execStart(t.home)).toContain(`"${orphan}"`);
  });
});
