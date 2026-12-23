import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CliError } from "../cli/errors.js";
import { join, launchdPlist, systemdUnit, type JoinDeps, type RunResult } from "./join.js";

function setup(platform: NodeJS.Platform, opts: { reachable?: boolean; pairStatus?: number } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "join-"));
  const bundle = path.join(home, "bundle");
  fs.mkdirSync(bundle);
  fs.writeFileSync(path.join(bundle, "workerd.mjs"), "");
  const calls: string[] = [];
  const logs: string[] = [];
  const cfg = path.join(home, "state", "workerd");
  const deps: JoinDeps = {
    platform,
    home,
    env: { PATH: "/usr/bin", WORKERD_CONFIG_DIR: cfg },
    uid: 501,
    user: "me",
    node: "/n/node",
    fetch: (async () => {
      if (opts.reachable === false) throw new TypeError("fetch failed");
      return new Response("{}");
    }) as typeof fetch,
    run: (cmd, args): RunResult => {
      calls.push([cmd, ...args].join(" "));
      if (args.includes("pair")) {
        if (opts.pairStatus) return { status: opts.pairStatus, stdout: "", stderr: "pairing failed (401): bad code" };
        fs.mkdirSync(cfg, { recursive: true });
        fs.writeFileSync(path.join(cfg, "hub.json"), JSON.stringify({ hubUrl: "https://hub.ts.net", token: "t", hostId: "h" }));
      }
      return { status: 0, stdout: "ok", stderr: "" };
    },
    log: (m) => logs.push(m),
    defaultWorkerd: () => path.join(bundle, "workerd.mjs"),
  };
  return { home, cfg, deps, calls, logs };
}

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
    expect(s.calls).toContain("loginctl enable-linger me");
    const unit = fs.readFileSync(path.join(s.home, ".config/systemd/user/wolfpack-workerd.service"), "utf8");
    expect(unit).toContain(`"--key-file" "${s.cfg}/keys.env"`);
    expect(unit).toContain(`"--wolves" "${s.home}/wolves/local"`);
    expect(unit).toContain("WantedBy=default.target");
    expect(fs.statSync(path.join(s.cfg, "keys.env")).mode & 0o777).toBe(0o600);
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
    expect(s.calls).toContain(`launchctl bootstrap gui/501 ${s.home}/Library/LaunchAgents/com.wolfpack.workerd.plist`);
    const plist = fs.readFileSync(path.join(s.home, "Library/LaunchAgents/com.wolfpack.workerd.plist"), "utf8");
    expect(plist).toContain("<string>--key-file</string>");
    expect(plist).toContain("<key>RunAtLoad</key><true/>");
  });

  it("escapes xml in the plist and quotes the systemd command", () => {
    const p = { home: "/h", configDir: "/h/c", keyFile: "/h/c/k", wolvesDir: "/h/a&b", workerd: "/b/workerd.mjs", node: "/n", port: 7142, logDir: "/h/l" };
    expect(launchdPlist(p, "/bin")).toContain("/h/a&amp;b");
    expect(systemdUnit(p)).toContain('ExecStart="/n" "/b/workerd.mjs"');
  });
});
