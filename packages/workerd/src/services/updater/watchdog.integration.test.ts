// wolfpack-test: no-cache
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { markVerified } from "./layout.js";
import { readStatus, writeStatus } from "./status.js";
import { writeWatchdog, type WatchdogConfig } from "./watchdog.js";

let dir = "";
let root = "";
let server: Server;
let port = 0;
let healthy = new Set<string>();

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "wd-"));
  root = path.join(dir, "root");
  for (const v of ["1.0.0", "1.1.0", "0.9.0", "0.8.0"]) {
    mkdirSync(path.join(root, "versions", v), { recursive: true });
    markVerified(path.join(root, "versions", v));
  }
  symlinkSync(path.join("versions", "1.1.0"), path.join(root, "wolfpack"));
  symlinkSync(path.join("versions", "1.0.0"), path.join(root, "previous"));
  writeStatus(root, { state: "restarting", from: "1.0.0", to: "1.1.0" });
  healthy = new Set();
  // A stand-in workerd: answers /healthz with the bundle version the wolfpack link points at, when that version is "healthy".
  server = createServer((_req, res) => {
    const v = path.basename(readlinkSync(path.join(root, "wolfpack")));
    if (!healthy.has(v)) return void res.writeHead(503).end();
    res.end(JSON.stringify({ ok: true, bundle: v }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as { port: number }).port;
});
afterEach(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A fake systemctl: active, with an InvocationID that is stable, or changes on every call while `wolfpack` points at `crashing`. */
function fakeSystemctl(crashing?: string): string {
  const f = path.join(dir, "systemctl");
  writeFileSync(f, `#!/bin/sh\ncur=$(basename "$(readlink ${root}/wolfpack)")\nid=stable\n${crashing ? `[ "$cur" = ${crashing} ] && id=$RANDOM$RANDOM` : ""}\necho ActiveState=active\necho InvocationID=$id\necho NRestarts=0\n`);
  chmodSync(f, 0o755);
  return f;
}
function runWatchdog(over: Partial<WatchdogConfig> = {}): Promise<void> {
  const cfg: WatchdogConfig = {
    root,
    to: "1.1.0",
    from: "1.0.0",
    units: ["u"],
    restart: [{ cmd: "true", args: [] }],
    probe: { kind: "systemd-user" },
    ctl: over.ctl ?? { systemctl: fakeSystemctl() },
    host: "127.0.0.1",
    port,
    settleMs: 150,
    healthTimeoutMs: 2500,
    pollMs: 50,
    keep: ["1.1.0", "1.0.0", "0.9.0"],
    ...over,
  };
  const argv = writeWatchdog(cfg, "t");
  return new Promise((resolve) => execFile(argv[0]!, argv.slice(1), { timeout: 30_000 }, () => resolve()));
}
const cur = () => path.basename(readlinkSync(path.join(root, "wolfpack")));

describe("update watchdog (the real script, outside workerd)", () => {
  it("passes: the unit is active, stable across the settle and /healthz answers the new version; then it prunes and frees the lock", async () => {
    healthy = new Set(["1.1.0", "1.0.0"]);
    await runWatchdog();
    expect(readStatus(root)).toMatchObject({ state: "healthy" });
    expect(cur()).toBe("1.1.0");
    expect(existsSync(path.join(root, "versions", "0.8.0"))).toBe(false); // pruned
    expect(existsSync(path.join(root, "versions", "0.9.0"))).toBe(true);
    expect(existsSync(path.join(root, "update", "lock"))).toBe(false);
  });

  it("fails the new version, switches back, restarts and records rolled-back when the previous one is healthy", async () => {
    healthy = new Set(["1.0.0"]);
    await runWatchdog({ healthTimeoutMs: 600 });
    expect(readStatus(root)).toMatchObject({ state: "rolled-back", rolledBack: true });
    expect(cur()).toBe("1.0.0");
    expect(path.basename(readlinkSync(path.join(root, "previous")))).toBe("1.1.0");
  });

  it("writes failed with rollback-unhealthy when the old version is unhealthy too", async () => {
    healthy = new Set();
    await runWatchdog({ healthTimeoutMs: 500 });
    expect(readStatus(root)).toMatchObject({ state: "failed", errorCode: "rollback-unhealthy" });
  });

  it("a unit whose InvocationID changes during the settle (a crash loop) fails even though /healthz answers", async () => {
    healthy = new Set(["1.1.0", "1.0.0"]);
    await runWatchdog({ ctl: { systemctl: fakeSystemctl("1.1.0") }, healthTimeoutMs: 600 });
    expect(readStatus(root)).toMatchObject({ state: "rolled-back" });
    expect(cur()).toBe("1.0.0");
  });

  it("does nothing when the status no longer says this launch is restarting (a launchd job run again)", async () => {
    healthy = new Set(["1.1.0", "1.0.0"]);
    writeStatus(root, { state: "healthy", from: "1.0.0", to: "1.1.0" });
    await runWatchdog();
    expect(readStatus(root)).toMatchObject({ state: "healthy" });
    expect(existsSync(path.join(root, "versions", "0.8.0"))).toBe(true); // no prune
    writeStatus(root, { state: "restarting", to: "1.1.0", job: "other" });
    await runWatchdog({ job: "mine" });
    expect(readStatus(root)).toMatchObject({ state: "restarting", job: "other" });
  });

  it("on a root host an error-priority journal line for a unit's new invocation fails the version even though it is healthy", async () => {
    healthy = new Set(["1.1.0", "1.0.0"]);
    const sc = path.join(dir, "systemctl-sys2");
    writeFileSync(sc, `#!/bin/sh\necho ActiveState=active\necho InvocationID=inv-$(basename "$(readlink ${root}/wolfpack)")\necho NRestarts=0\n`);
    chmodSync(sc, 0o755);
    const jc = path.join(dir, "journalctl");
    // Errors are logged only for the 1.1.0 invocation.
    writeFileSync(jc, `#!/bin/sh\ncase "$*" in *inv-1.1.0*) echo "boom: cannot open db";; esac\n`);
    chmodSync(jc, 0o755);
    await runWatchdog({ probe: { kind: "systemd-system" }, ctl: { systemctl: sc, journalctl: jc }, healthTimeoutMs: 800 });
    expect(readStatus(root)).toMatchObject({ state: "rolled-back" });
    expect(cur()).toBe("1.0.0");
  });

  it("does not count an answer from the old version as healthy (the bundle must be the new one)", async () => {
    healthy = new Set(["1.0.0"]);
    // /healthz reports whatever the link points at; point the status at a version the server never serves
    await runWatchdog({ to: "1.1.0", healthTimeoutMs: 400 });
    expect(readStatus(root)?.state).not.toBe("healthy");
    expect(readFileSync(path.join(root, "update", "status.json"), "utf8")).toContain("rolled-back");
  });

  it("on a root host probes the SYSTEM manager (no --user) and a missing wolfd socket fails the new version", async () => {
    healthy = new Set(["1.1.0", "1.0.0"]);
    const f = path.join(dir, "systemctl-sys");
    // Refuses --user like a root host with no user manager would.
    writeFileSync(f, `#!/bin/sh\n[ "$1" = "--user" ] && exit 1\necho ActiveState=active\necho InvocationID=stable\necho NRestarts=0\n`);
    chmodSync(f, 0o755);
    const sock = path.join(dir, "serve.sock");
    writeFileSync(sock, "");
    await runWatchdog({ probe: { kind: "systemd-system" }, ctl: { systemctl: f }, extra: { sockets: [sock] } });
    expect(readStatus(root)).toMatchObject({ state: "healthy" });
    writeStatus(root, { state: "restarting", from: "1.0.0", to: "1.1.0" });
    rmSync(sock);
    await runWatchdog({ probe: { kind: "systemd-system" }, ctl: { systemctl: f }, extra: { sockets: [sock] }, healthTimeoutMs: 500 });
    expect(readStatus(root)).toMatchObject({ state: "failed", errorCode: "rollback-unhealthy" }); // the socket is missing on the old version too
  });
});
