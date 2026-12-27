import { describe, expect, it } from "vitest";
import { hubServiceBackend, type ServiceDeps } from "./hub-service.js";

/** Fake exec + in-memory fs; records every external command. */
function fake(platform: NodeJS.Platform, execStatus = 0, execStdout = "") {
  const files = new Map<string, string>();
  const calls: string[][] = [];
  const dirs = new Set<string>();
  const deps: ServiceDeps = {
    platform,
    home: "/home/u",
    uid: 501,
    nodePath: "/opt/node/bin/node",
    binPath: "/opt/wolfpack/dist/bin/wolfpack.js",
    exec: (cmd, args) => {
      calls.push([cmd, ...args]);
      return { status: execStatus, stdout: execStdout };
    },
    fs: { mkdirp: (p) => void dirs.add(p), write: (p, c) => void files.set(p, c), remove: (p) => void files.delete(p), exists: (p) => files.has(p) },
  };
  return { deps, files, calls, dirs };
}
const spec = { dataDir: "/data/hub", port: 3142 };

describe("hub service", () => {
  it("macOS install writes a launchd plist that runs the installed wolfpack hub serve, no repo path", () => {
    const f = fake("darwin");
    hubServiceBackend(f.deps).install(spec);
    const [path, plist] = [...f.files.entries()][0]!;
    expect(path).toBe("/home/u/Library/LaunchAgents/com.wolfpack.hub.plist");
    expect(plist).toContain("<string>com.wolfpack.hub</string>");
    expect(plist).toContain(
      "<string>/opt/node/bin/node</string>\n\t\t<string>/opt/wolfpack/dist/bin/wolfpack.js</string>\n\t\t<string>hub</string>\n\t\t<string>serve</string>",
    );
    expect(plist).toContain("<string>--data-dir</string>\n\t\t<string>/data/hub</string>");
    expect(plist).not.toMatch(/scripts\/|stack\.mjs|caffeinate/);
    expect(f.calls).toContainEqual(["launchctl", "bootstrap", "gui/501", path]);
  });

  it("an all-local install passes the ledger dir and machine id to the hub, on launchd and systemd", () => {
    const local = { ...spec, localLedgerDir: "/home/u/.wolfpack/usage", localMachine: "alpha" };
    const mac = fake("darwin");
    hubServiceBackend(mac.deps).install(local);
    const plist = [...mac.files.values()][0]!;
    expect(plist).toContain("<key>HUBD_LOCAL_LEDGER_DIR</key>\n\t\t<string>/home/u/.wolfpack/usage</string>");
    expect(plist).toContain("<key>HUBD_LOCAL_MACHINE</key>\n\t\t<string>alpha</string>");
    const lin = fake("linux");
    hubServiceBackend(lin.deps).install(local);
    const unit = [...lin.files.values()][0]!;
    expect(unit).toContain('Environment="HUBD_LOCAL_LEDGER_DIR=/home/u/.wolfpack/usage"');
    expect(unit).toContain('Environment="HUBD_LOCAL_MACHINE=alpha"');
  });

  it("linux install writes a systemd user unit with the installed ExecStart and uninstall removes it", () => {
    const f = fake("linux");
    const b = hubServiceBackend(f.deps);
    b.install(spec);
    const unit = f.files.get("/home/u/.config/systemd/user/wolfpack-hub.service")!;
    expect(unit).toContain('ExecStart="/opt/node/bin/node" "/opt/wolfpack/dist/bin/wolfpack.js" "hub" "serve" "--data-dir" "/data/hub" "--port" "3142"');
    expect(f.calls).toContainEqual(["systemctl", "--user", "enable", "wolfpack-hub.service"]);
    b.uninstall();
    expect(f.files.size).toBe(0);
    expect(f.calls).toContainEqual(["systemctl", "--user", "disable", "--now", "wolfpack-hub.service"]);
  });

  it("quotes spaces, %, $ and & in the unit and plist, and creates the launchd log dir", () => {
    const odd = { dataDir: '/data/my hub/50%/$HOME/a&b"q', port: 3142 };
    const l = fake("linux");
    l.deps.binPath = "/opt/wolf pack/bin.js";
    hubServiceBackend(l.deps).install(odd);
    const unit = l.files.get("/home/u/.config/systemd/user/wolfpack-hub.service")!;
    expect(unit).toContain('"/opt/wolf pack/bin.js" "hub" "serve" "--data-dir" "/data/my hub/50%%/$$HOME/a&b\\"q" "--port" "3142"');
    const m = fake("darwin");
    m.deps.binPath = "/opt/wolf pack/bin.js";
    hubServiceBackend(m.deps).install(odd);
    const plist = [...m.files.values()][0]!;
    expect(plist).toContain("<string>/opt/wolf pack/bin.js</string>");
    expect(plist).toContain('<string>/data/my hub/50%/$HOME/a&amp;b"q</string>');
    expect(m.dirs.has("/home/u/Library/Logs/wolfpack")).toBe(true);
  });

  it("rejects control characters in a systemd unit word", () => {
    const l = fake("linux");
    expect(() => hubServiceBackend(l.deps).install({ dataDir: "/data/a\nExecStart=/bin/evil", port: 3142 })).toThrow(/control character/);
  });

  it("status maps the tool's exit to running or stopped", () => {
    expect(hubServiceBackend(fake("linux", 0).deps).status()).toBe("running");
    expect(hubServiceBackend(fake("linux", 3).deps).status()).toBe("stopped");
    expect(hubServiceBackend(fake("darwin", 0, "\tstate = running\n").deps).status()).toBe("running");
    expect(hubServiceBackend(fake("darwin", 113).deps).status()).toBe("stopped");
  });

  it("logs come from journalctl on linux and the plist log file on macOS", () => {
    expect(hubServiceBackend(fake("linux").deps).logs(20, true)).toEqual({
      cmd: "journalctl",
      args: ["--user", "-u", "wolfpack-hub.service", "-n", "20", "-f"],
    });
    expect(hubServiceBackend(fake("darwin").deps).logs(20, false)).toEqual({ cmd: "tail", args: ["-n", "20", "/home/u/Library/Logs/wolfpack/hub.log"] });
  });
});
