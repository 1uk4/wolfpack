// wolfpack-test: no-cache
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ServiceAdapter } from "./adapters.js";
import { runRootUpdate, seedRoot } from "./root-oneshot.js";
import { markVerified } from "./layout.js";
import { readStatus, writeStatus } from "./status.js";
import type { WatchdogConfig } from "./watchdog.js";

let dir = "";
let server: Server;
let base = "";
let tarball = Buffer.alloc(0);
let noBundle = false;
const sha = () => createHash("sha256").update(tarball).digest("hex");

function header(name: string, size: number): Buffer {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100);
  h.write("0000644\0", 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  h.write(`${size.toString(8).padStart(11, "0")}\0`, 124);
  h.write("00000000000\0", 136);
  h.write("        ", 148);
  h.write("0", 156);
  h.write("ustar\0", 257);
  h.write("00", 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return h;
}
function bundle(version: string): Buffer {
  const body = Buffer.from(JSON.stringify({ schema: 1, version }));
  return gzipSync(Buffer.concat([header("versions.json", body.length), body, Buffer.alloc((512 - (body.length % 512)) % 512), Buffer.alloc(1024)]));
}

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "root-oneshot-"));
  tarball = bundle("1.1.0");
  noBundle = false;
  server = createServer((req, res) => {
    if (req.url === "/manifest.json" && noBundle) return void res.end(JSON.stringify({ schema: 1, components: { cli: {} } }));
    if (req.url === "/manifest.json") return void res.end(JSON.stringify({ bundle: { version: "1.1.0", url: `${base}/b.tar.gz`, sha256: sha() } }));
    if (req.url === "/b.tar.gz") return void res.end(tarball);
    if (req.url === "/b.tar.gz.sha256") return void res.end(`${sha()}  b\n`);
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterEach(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

// An adapter that would fail loudly if the dry run restarted anything.
const adapter: ServiceAdapter = {
  kind: "systemd-system",
  unitsFor: () => ["hubd.service"],
  restartCommands: () => [{ cmd: "false", args: [] }],
  isActive: async () => true,
  launchOutside: () => ({ cmd: "false", args: [] }),
  probe: { kind: "systemd-system" },
};
function setup(request: string) {
  const root = path.join(dir, "opt");
  mkdirSync(path.join(root, "wolfpack"), { recursive: true });
  writeFileSync(path.join(root, "wolfpack", "versions.json"), JSON.stringify({ schema: 1, version: "1.0.0" }));
  const stateDir = path.join(dir, "state");
  mkdirSync(stateDir);
  writeFileSync(path.join(stateDir, "update-request.json"), request);
  return { root, stateDir };
}
const opts = (root: string, stateDir: string, dryRun: boolean) => ({
  instance: "run" as const,
  dryRun,
  root,
  stateDir,
  workerdPort: 1,
  hubd: { host: "127.0.0.1", port: 2 },
  manifestUrlOverride: `${base}/manifest.json`,
  adapter,
  runDir: dir,
  log: () => {},
});

describe("root oneshot", () => {
  it("--dry-run downloads, verifies and unpacks the new version but does not switch or restart anything", async () => {
    const { root, stateDir } = setup('{"channel":"stable","force":false,"clearFailed":false}');
    expect(await runRootUpdate(opts(root, stateDir, true))).toBe(0);
    expect(existsSync(path.join(root, "versions", "1.1.0", "versions.json"))).toBe(true);
    expect(path.basename(readlinkSync(path.join(root, "wolfpack")))).toBe("1.0.0"); // converted from the plain dir, never switched
    expect(readStatus(root)).toMatchObject({ state: "idle", to: "1.1.0" });
  });

  it("takes the channel from the machine's subscription file when there is no request, stable when it is absent, and the request's when there is one", async () => {
    const channelOf = async (request: string | null, sub: string | null) => {
      const { root, stateDir } = setup(request ?? "{}");
      if (request === null) rmSync(path.join(stateDir, "update-request.json"));
      const subFile = path.join(dir, "subscription.json");
      if (sub !== null) writeFileSync(subFile, sub);
      const lines: string[] = [];
      await runRootUpdate({ ...opts(root, stateDir, true), env: { WOLFPACK_SUBSCRIPTION_FILE: subFile }, log: (m) => lines.push(m) });
      rmSync(subFile, { force: true });
      rmSync(path.join(dir, "opt"), { recursive: true, force: true });
      rmSync(stateDir, { recursive: true, force: true });
      return lines.find((l) => l.startsWith("channel "));
    };
    expect(await channelOf(null, '{"channel":"main"}')).toBe("channel main (subscription file)");
    expect(await channelOf(null, null)).toBe("channel stable (subscription file)");
    expect(await channelOf('{"channel":"stable","force":false,"clearFailed":false}', '{"channel":"main"}')).toBe("channel stable (request)");
  });

  it("refuses a plain run when the machine's subscription file cannot be parsed, so it never falls back to stable", async () => {
    const { root, stateDir } = setup("{}");
    rmSync(path.join(stateDir, "update-request.json"));
    const subFile = path.join(dir, "subscription.json");
    writeFileSync(subFile, "{not json");
    const lines: string[] = [];
    expect(await runRootUpdate({ ...opts(root, stateDir, true), env: { WOLFPACK_SUBSCRIPTION_FILE: subFile }, log: (m) => lines.push(m) })).toBe(1);
    expect(lines).toContain("refusing to update: the machine's subscription file cannot be read");
    expect(lines.some((l) => l.startsWith("channel "))).toBe(false);
  });

  it("refuses a request with an extra field before fetching anything", async () => {
    const { root, stateDir } = setup('{"channel":"stable","force":false,"clearFailed":false,"url":"http://evil.example/x"}');
    expect(await runRootUpdate(opts(root, stateDir, false))).toBe(1);
    expect(existsSync(path.join(root, "versions", "1.1.0"))).toBe(false);
  });

  it("seed lays out versions/<v>, the link and .verified on an empty root, from the channel and from a checked local file", async () => {
    const fromChannel = path.join(dir, "seed-a");
    expect(await seedRoot({ ...opts(fromChannel, dir, false), instance: "run" })).toBe(0);
    expect(path.basename(readlinkSync(path.join(fromChannel, "wolfpack")))).toBe("1.1.0");
    expect(existsSync(path.join(fromChannel, "versions", "1.1.0", ".verified"))).toBe(true);
    const file = path.join(dir, "b.tar.gz");
    writeFileSync(file, tarball);
    const fromFile = path.join(dir, "seed-b");
    expect(await seedRoot({ ...opts(fromFile, dir, false), file: { path: file, sha256: "0".repeat(64) } })).toBe(1); // wrong sha: refused
    expect(existsSync(path.join(fromFile, "wolfpack"))).toBe(false);
    expect(await seedRoot({ ...opts(fromFile, dir, false), file: { path: file, sha256: sha() } })).toBe(0);
    expect(path.basename(readlinkSync(path.join(fromFile, "wolfpack")))).toBe("1.1.0");
  });

  it("a first install from a manifest without a bundle fails and says there is nothing to install", async () => {
    noBundle = true;
    const root = path.join(dir, "seed-none");
    const lines: string[] = [];
    expect(await seedRoot({ ...opts(root, dir, false), log: (m) => lines.push(m) })).toBe(1);
    expect(lines.at(-1)).toContain("has no bundle, so there is nothing to install");
  });

  it("fails and names the error when the update fails and status.json cannot be written", async () => {
    const { root, stateDir } = setup('{"channel":"stable","force":false,"clearFailed":false}');
    writeStatus(root, { state: "idle" }, Date.now() - 1000);
    mkdirSync(path.join(root, "update", `status.json.${process.pid}.tmp`));
    const lines: string[] = [];
    expect(await runRootUpdate({ ...opts(root, stateDir, true), log: (m) => lines.push(m) })).toBe(1);
    expect(lines.at(-1)).toContain("update: failed (EISDIR");
  });

  const req = '{"channel":"stable","force":false,"clearFailed":false}';
  const multi: ServiceAdapter = {
    ...adapter,
    unitsFor: () => ["hubd.service", "wolfd@alpha.service", "wolfd@beta.service", "workerd-wolves.service"],
    restartCommands: (units) => units.map((u) => ({ cmd: "true", args: ["restart", u] })),
  };
  const verdict = (state: "healthy" | "rolled-back") => async (cfg: WatchdogConfig) => {
    writeStatus(cfg.root, { state });
    return { code: 0, signal: null };
  };

  it("exits 2 when the watchdog's verdict is rolled-back, and only restarts wolves that were running", async () => {
    const { root, stateDir } = setup(req);
    let seen: WatchdogConfig | undefined;
    const code = await runRootUpdate({
      ...opts(root, stateDir, false),
      adapter: multi,
      unitWasActive: async (u) => u === "wolfd@alpha.service",
      watchdog: async (cfg) => ((seen = cfg), verdict("rolled-back")(cfg)),
    });
    expect(code).toBe(2);
    expect(seen?.units).toEqual(["hubd.service", "wolfd@alpha.service", "workerd-wolves.service"]); // beta is stopped: never started
    expect(seen?.restart.map((c) => c.args[1])).toEqual(["hubd.service", "wolfd@alpha.service", "workerd-wolves.service"]);
  });

  it("the rollback instance switches to the previous version and exits 0 when that is healthy", async () => {
    const root = path.join(dir, "opt");
    for (const v of ["1.0.0", "1.1.0"]) {
      mkdirSync(path.join(root, "versions", v), { recursive: true });
      writeFileSync(path.join(root, "versions", v, "versions.json"), JSON.stringify({ schema: 1, version: v }));
      markVerified(path.join(root, "versions", v));
    }
    symlinkSync(path.join("versions", "1.1.0"), path.join(root, "wolfpack"));
    symlinkSync(path.join("versions", "1.0.0"), path.join(root, "previous"));
    let to = "";
    const code = await runRootUpdate({ ...opts(root, dir, false), instance: "rollback", watchdog: async (cfg) => ((to = cfg.to), verdict("healthy")(cfg)) });
    expect(code).toBe(0);
    expect(to).toBe("1.0.0");
  });

  it("a watchdog that dies with a non-zero exit is reconciled by going back through the same path, and the oneshot fails", async () => {
    const { root, stateDir } = setup(req);
    const calls: string[] = [];
    const code = await runRootUpdate({
      ...opts(root, stateDir, false),
      watchdog: async (cfg) => {
        calls.push(cfg.to);
        if (calls.length === 1) return { code: 1, signal: null }; // died mid-check; status still says restarting
        return verdict("healthy")(cfg);
      },
    });
    expect(calls).toEqual(["1.1.0", "1.0.0"]);
    expect(code).toBe(2);
    expect(readStatus(root)).toMatchObject({ state: "rolled-back", errorCode: "watchdog-lost" });
    expect(path.basename(readlinkSync(path.join(root, "wolfpack")))).toBe("1.0.0");
  });

  it("refuses at once while another update holds the lock", async () => {
    const { root, stateDir } = setup(req);
    mkdirSync(path.join(root, "update"), { recursive: true });
    writeFileSync(path.join(root, "update", "lock"), JSON.stringify({ pid: process.pid, at: Date.now(), token: "other" }));
    expect(await runRootUpdate(opts(root, stateDir, false))).toBe(1);
    expect(existsSync(path.join(root, "versions", "1.1.0"))).toBe(false);
  });

  const wolves: Server[] = [];
  afterEach(() => wolves.splice(0).forEach((w) => (w.closeAllConnections(), w.close())));

  async function wolf(name: string, answer: (method: string) => { code?: number; body: unknown } | undefined): Promise<string[]> {
    const seen: string[] = [];
    mkdirSync(path.join(dir, `wolfd-${name}`), { recursive: true });
    const s = createServer((req, res) => {
      seen.push(req.method!);
      req.resume();
      const a = answer(req.method!);
      if (!a) return;
      res.writeHead(a.code ?? 200).end(JSON.stringify(a.body));
    });
    await new Promise<void>((r) => s.listen(path.join(dir, `wolfd-${name}`, "serve.sock"), r));
    wolves.push(s);
    return seen;
  }
  const working = {
    draining: true,
    id: "x",
    hold: "all",
    state: "waiting",
    deadline: "2030-01-01T00:00:00.000Z",
    waiting: [{ kind: "tool", title: "Tidy notes" }],
  };
  const drained = { ...working, state: "drained", waiting: [] };
  const waitOpts = (root: string, stateDir: string, started: string[]) => ({
    ...opts(root, stateDir, false),
    adapter: multi,
    unitWasActive: async () => true,
    idlePollMs: 20,
    forcePollMs: 20,
    watchdog: async (cfg: WatchdogConfig) => (started.push(cfg.to), verdict("healthy")(cfg)),
  });
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(ok()).toBe(true);
  };

  it("drains every wolf it will restart before restarting, and shows the wait to the workerd group only", async () => {
    const { root, stateDir } = setup(req);
    let done = false;
    const alpha = await wolf("alpha", () => ({ body: done ? drained : working }));
    const beta = await wolf("beta", () => ({ body: drained }));
    const started: string[] = [];
    const run = runRootUpdate(waitOpts(root, stateDir, started));
    await until(() => readStatus(root)?.state === "waiting-idle");
    expect(readStatus(root)?.waitingOn).toEqual([{ wolf: "alpha", kind: "tool", title: "Tidy notes" }]);
    expect(Date.parse(readStatus(root)!.waitingUntil!)).toBeGreaterThan(Date.now() + 29 * 60_000);
    const st = statSync(path.join(root, "update", "status.json"));
    expect([st.mode & 0o777, st.gid]).toEqual([0o640, statSync(stateDir).gid]);
    expect(started).toEqual([]);
    done = true;
    expect(await run).toBe(0);
    expect(started).toEqual(["1.1.0"]);
    expect(alpha).toContain("PUT");
    expect(beta).toContain("PUT");
  });

  it("Restart now ends the wait only for the waiting job's own id, and the file never outlives a read", async () => {
    const { root, stateDir } = setup(req);
    const forceFile = path.join(stateDir, "force-restart");
    writeFileSync(forceFile, "left-over");
    const alpha = await wolf("alpha", () => ({ body: working }));
    const started: string[] = [];
    const run = runRootUpdate(waitOpts(root, stateDir, started));
    await until(() => readStatus(root)?.state === "waiting-idle");
    writeFileSync(forceFile, "another-job");
    await until(() => !existsSync(forceFile));
    await new Promise((r) => setTimeout(r, 100));
    expect(started).toEqual([]);
    writeFileSync(forceFile, readStatus(root)!.waitJob!);
    expect(await run).toBe(0);
    expect(started).toEqual(["1.1.0"]);
    expect(existsSync(forceFile)).toBe(false);
    expect(alpha).toContain("PUT");
  });

  it("never interrupts a wolf that cannot drain: at the limit it gives up, restarts nothing and does not promise a retry", async () => {
    const { root, stateDir } = setup(req);
    await wolf("alpha", (method) => (method === "GET" ? { body: { wolves: [{ name: "alpha", status: "busy" }], running: [] } } : { code: 404, body: {} }));
    const started: string[] = [];
    expect(await runRootUpdate({ ...waitOpts(root, stateDir, started), idleTimeoutMs: 100 })).toBe(0);
    expect(readStatus(root)).toMatchObject({ state: "waiting-idle", pendingIdle: true, blocked: "stays" });
    expect(started).toEqual([]);
  });

  it("counts a wolf that does not answer as busy, never interrupts it at the limit, and Restart now still restarts", { timeout: 60_000 }, async () => {
    const { root, stateDir } = setup(req);
    await wolf("alpha", () => undefined);
    let idleAnswers = 1;
    await wolf("beta", (method) => {
      if (method !== "GET") return idleAnswers ? { code: 404, body: {} } : undefined;
      return idleAnswers-- > 0 ? { body: { wolves: [{ name: "beta", status: "online" }] } } : undefined;
    });
    const started: string[] = [];
    expect(await runRootUpdate({ ...waitOpts(root, stateDir, started), idleTimeoutMs: 5_000 })).toBe(0);
    expect(started).toEqual([]);
    expect(readStatus(root)).toMatchObject({ state: "waiting-idle", blocked: "stays", waitingOn: [{ wolf: "alpha" }, { wolf: "beta" }] });

    writeFileSync(path.join(stateDir, "update-request.json"), JSON.stringify({ channel: "stable", force: true, clearFailed: false }));
    expect(await runRootUpdate(waitOpts(root, stateDir, started))).toBe(0);
    expect(started).toEqual(["1.1.0"]);
  });
});
