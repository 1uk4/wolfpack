// wolfpack-test: no-cache
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { InventoryUpdateStateSchema, type DrainWait } from "@wolfpack/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCommandRunner } from "../../router/commands.js";
import { type ServiceAdapter } from "./adapters.js";
import { markVerified } from "./layout.js";
import { acquireLock, readStatus, toUpdateState, updateDir, writeStatus, type UpdateStatus } from "./status.js";
import { createUpdater, type Updater, type UpdaterDeps, type Wolves } from "./updater.js";
import type { WatchdogConfig } from "./watchdog.js";

let dir = "";
let server: Server;
let base = "";
let bundles: Record<string, { buf: Buffer; sha: string }> = {};
let manifest: { bundle?: unknown } = {};
let sha256File: string | undefined;
let launched: WatchdogConfig[] = [];
let launchResult: { ok: true } | { ok: false; error: string } = { ok: true };
let active = true;

/** A raw ustar archive, so hostile members (../, absolute, fifo, escaping symlink) can be built exactly. */
function tarEntry(name: string, o: { type?: string; content?: string; link?: string } = {}): Buffer {
  const body = Buffer.from(o.content ?? "");
  const h = Buffer.alloc(512);
  h.write(name, 0, 100);
  h.write("0000644\0", 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  h.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
  h.write("00000000000\0", 136);
  h.write("        ", 148);
  h.write(o.type ?? "0", 156);
  h.write(o.link ?? "", 157, 100);
  h.write("ustar\0", 257);
  h.write("00", 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return Buffer.concat([h, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}
function makeTar(version: string, extra: Buffer[] = []): { buf: Buffer; sha: string } {
  const raw = Buffer.concat([tarEntry("versions.json", { content: JSON.stringify({ schema: 1, version }) }), ...extra, Buffer.alloc(1024)]);
  const buf = gzipSync(raw);
  return { buf, sha: createHash("sha256").update(buf).digest("hex") };
}
function publish(version: string, extra: Buffer[] = [], sha?: string): void {
  const b = (bundles[version] = makeTar(version, extra));
  manifest = { bundle: { version, url: `${base}/${version}.tar.gz`, sha256: sha ?? b.sha } };
}

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "updater-"));
  bundles = {};
  launched = [];
  launchResult = { ok: true };
  sha256File = undefined;
  active = true;
  server = createServer((req, res) => {
    const m = /^\/(.+)\.tar\.gz(\.sha256)?$/.exec(req.url ?? "");
    if (req.url === "/manifest.json") return void res.end(JSON.stringify(manifest));
    if (req.url === "/redir.tar.gz") return void res.writeHead(302, { location: "https://evil.example/x.tar.gz" }).end();
    const b = m && bundles[m[1]!];
    if (!b) return void res.writeHead(404).end();
    res.end(m![2] ? `${sha256File ?? b.sha}  x\n` : b.buf);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterEach(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

const adapter: ServiceAdapter = {
  kind: "systemd-user",
  unitsFor: () => ["u"],
  restartCommands: () => [{ cmd: "true", args: [] }],
  isActive: async () => active,
  launchOutside: () => ({ cmd: "true", args: [] }),
  probe: { kind: "systemd-user" },
};

function mk(o: Partial<UpdaterDeps> = {}): { u: Updater; root: string } {
  const root = path.join(dir, "root");
  if (!existsSync(path.join(root, "wolfpack"))) {
    mkdirSync(path.join(root, "wolfpack"), { recursive: true });
    writeFileSync(path.join(root, "wolfpack", "versions.json"), JSON.stringify({ schema: 1, version: "1.0.0" }));
  }
  const u = createUpdater({
    root,
    adapter,
    manifestUrl: () => `${base}/manifest.json`,
    subscription: () => ({ channel: "stable", mode: "button", runtime: "bundle" }),
    ownDir: path.join(root, "wolfpack"),
    digest: async () => undefined,
    launch: async (cfg) => {
      launched.push(cfg);
      return launchResult;
    },
    sleep: async () => {},
    ...o,
  });
  return { u, root };
}
const cur = (root: string) => path.basename(readlinkSync(path.join(root, "wolfpack")));
const failedWith = async (u: Updater, root: string, code: string) => {
  u.run();
  await u.done();
  expect(readStatus(root)).toMatchObject({ state: "failed", errorCode: code });
  expect(existsSync(path.join(root, "versions", "1.1.0"))).toBe(false);
  expect(launched).toHaveLength(0);
};

describe("updater install", () => {
  it("installs a verified bundle, converts the plain dir, switches the link and hands the restart to the watchdog", async () => {
    publish("1.1.0");
    const { u, root } = mk();
    expect(u.run().ok).toBe(true);
    await u.done();
    expect(cur(root)).toBe("1.1.0");
    expect(path.basename(readlinkSync(path.join(root, "previous")))).toBe("1.0.0");
    expect(existsSync(path.join(root, "versions", "1.1.0", ".verified"))).toBe(true);
    expect(readStatus(root)).toMatchObject({ state: "restarting", from: "1.0.0", to: "1.1.0" });
    expect(launched).toHaveLength(1);
    expect(launched[0]).toMatchObject({ to: "1.1.0", from: "1.0.0", restart: [{ cmd: "true", args: [] }] });
  });

  it("a spawn failure switches back and is written to status.json, not swallowed", async () => {
    publish("1.1.0");
    launchResult = { ok: false, error: "could not start the update watchdog: no systemd-run" };
    const { u, root } = mk();
    u.run();
    await u.done();
    expect(cur(root)).toBe("1.0.0");
    expect(readStatus(root)).toMatchObject({ state: "failed", errorCode: "spawn", error: expect.stringContaining("systemd-run") });
  });

  it("refuses a lower version unless the run is a channel switch", async () => {
    publish("0.9.0");
    const a = mk();
    a.u.run();
    await a.u.done();
    // refused loudly: the console shows the code and message instead of a silent idle
    expect(readStatus(a.root)).toMatchObject({ state: "failed", errorCode: "downgrade-refused", error: expect.stringContaining("0.9.0") });
    expect(launched).toHaveLength(0);
    // an auto run stays quiet
    rmSync(path.join(dir, "root"), { recursive: true });
    const q = mk();
    q.u.run({ trigger: "auto" });
    await q.u.done();
    expect(readStatus(q.root)?.state).toBe("idle");
    rmSync(path.join(dir, "root"), { recursive: true });
    const b = mk();
    b.u.run({ channel: "main" });
    await b.u.done();
    expect(cur(b.root)).toBe("0.9.0");
    // the same channel as the stored one is not a switch: still refused
    rmSync(path.join(dir, "root"), { recursive: true });
    const c = mk();
    c.u.run({ channel: "stable" });
    await c.u.done();
    expect(cur(c.root)).toBe("1.0.0");
    expect(readStatus(c.root)).toMatchObject({ state: "failed", errorCode: "downgrade-refused" });
  });

  it("waits for idle (pending), restarts at once with force, and re-checks idle right before the switch", async () => {
    publish("1.1.0");
    const busy = { names: () => ["w"], busy: async () => true };
    const a = mk({ wolves: busy, idleTimeoutMs: 0, now: () => Date.now() });
    a.u.run();
    await a.u.done();
    expect(readStatus(a.root)).toMatchObject({ state: "waiting-idle", pendingIdle: true });
    expect(launched).toHaveLength(0);
    rmSync(path.join(dir, "root"), { recursive: true });
    // idle on the first look, busy again at the last moment: still no switch
    let looks = 0;
    const flaky = { names: () => ["w"], busy: async () => ++looks > 1 };
    const c = mk({ wolves: flaky, idleTimeoutMs: 0, now: () => Date.now() });
    c.u.run();
    await c.u.done();
    expect(cur(c.root)).toBe("1.0.0");
    rmSync(path.join(dir, "root"), { recursive: true });
    const f = mk({ wolves: busy });
    f.u.run({ force: true });
    await f.u.done();
    expect(readStatus(f.root)?.state).toBe("restarting");
    expect(launched).toHaveLength(1);
  });

  it("refuses run and rollback while the restart is being health-checked, but not once the watchdog's heartbeat is stale", async () => {
    publish("1.1.0");
    const { u, root } = mk();
    u.run();
    await u.done();
    launched = [];
    expect(u.run()).toMatchObject({ ok: false, code: "update_busy" });
    expect(u.rollback()).toMatchObject({ ok: false, code: "update_busy" });
    writeStatus(root, { state: "checking-health" }, Date.now() - 10 * 60_000);
    expect(u.run().ok).toBe(true);
    await u.done();
  });

  it("auto-update is not blocked by a transient manifest failure, but is by an install failure", async () => {
    const { u, root } = mk();
    manifest = {};
    u.run({ trigger: "auto" });
    await u.done();
    expect(readStatus(root)).toMatchObject({ state: "failed", errorCode: "manifest" });
    publish("1.1.0");
    expect(u.run({ trigger: "auto" })).toMatchObject({ ok: true, started: true });
    await u.done();
    writeStatus(root, { state: "failed", errorCode: "checksum" });
    expect(u.run({ trigger: "auto" })).toMatchObject({ ok: true, started: false });
  });

  it("a manifest without a bundle is no update, not a failure", async () => {
    const { u, root } = mk();
    manifest = { schema: 1, components: { cli: {} } } as typeof manifest;
    u.run();
    await u.done();
    expect(readStatus(root)).toMatchObject({ state: "idle", to: null, error: null, errorCode: null });
    expect(JSON.parse(readFileSync(path.join(root, "wolfpack", "versions.json"), "utf8"))).toMatchObject({ version: "1.0.0" });
    expect(launched).toHaveLength(0);
  });

  it.each([{}, []])("a manifest without a bundle whose components are %j is malformed", async (components) => {
    const { u, root } = mk();
    manifest = { schema: 1, components } as typeof manifest;
    await failedWith(u, root, "manifest");
  });

  it("installs the verified bundle when the bundle leaves the manifest during the idle wait", async () => {
    publish("1.1.0");
    let busy = true;
    const { u, root } = mk({
      wolves: { names: () => ["w"], busy: async () => busy },
      sleep: async () => {
        busy = false;
        manifest = { schema: 1, components: { cli: {} } } as typeof manifest;
      },
    });
    u.run();
    await u.done();
    expect(cur(root)).toBe("1.1.0");
    expect(launched).toHaveLength(1);
  });

  it("a user rollback goes back to the previous version through the watchdog", async () => {
    publish("1.1.0");
    const { u, root } = mk();
    u.run();
    await u.done();
    writeStatus(root, { state: "healthy" });
    launched = [];
    expect(u.rollback()).toMatchObject({ ok: true });
    await u.done();
    expect(cur(root)).toBe("1.0.0");
    expect(launched[0]).toMatchObject({ to: "1.0.0", from: "1.1.0" });
  });

  it("only switches to a version dir carrying .verified, otherwise downloads it again", async () => {
    publish("1.1.0");
    const { u, root } = mk();
    mkdirSync(path.join(root, "versions", "1.1.0"), { recursive: true });
    writeFileSync(path.join(root, "versions", "1.1.0", "junk"), "x"); // half-unpacked, no marker
    u.run();
    await u.done();
    expect(existsSync(path.join(root, "versions", "1.1.0", "junk"))).toBe(false);
    expect(existsSync(path.join(root, "versions", "1.1.0", ".verified"))).toBe(true);
  });

  it("refuses in source mode with a pointer to wolfpack runtime update", () => {
    const { u } = mk({ subscription: () => ({ channel: "stable", mode: "button", runtime: "source" }) });
    const r = u.run();
    expect(r).toMatchObject({ ok: false, code: "unsupported" });
    expect((r as { message: string }).message).toContain("wolfpack runtime update");
  });
});

describe("updater resume reconcile", () => {
  it("does nothing while the watchdog's heartbeat is fresh (never in parallel with it)", async () => {
    publish("1.1.0");
    const { u, root } = mk();
    u.run();
    await u.done();
    launched = [];
    await u.resume();
    expect(readStatus(root)?.state).toBe("restarting");
    expect(launched).toHaveLength(0);
  });

  it("goes back with a fresh watchdog when the old one died and the new version is not running", async () => {
    publish("1.1.0");
    const { u, root } = mk();
    u.run();
    await u.done();
    launched = [];
    active = false; // the new version is not running healthy
    writeStatus(root, { state: "checking-health" }, Date.now() - 10 * 60_000);
    await u.resume();
    expect(cur(root)).toBe("1.0.0");
    expect(launched[0]).toMatchObject({ to: "1.0.0", from: "1.1.0" });
  });

  it("records rolled-back only after the link is back on the old version (the old one runs but the link still names the new one)", async () => {
    publish("1.1.0");
    const { u, root } = mk();
    u.run();
    await u.done();
    expect(cur(root)).toBe("1.1.0");
    writeStatus(root, { state: "checking-health" }, Date.now() - 10 * 60_000);
    await mk({ ownDir: path.join(root, "versions", "1.0.0") }).u.resume(); // this process runs 1.0.0
    expect(readStatus(root)?.state).toBe("rolled-back");
    expect(cur(root)).toBe("1.0.0");
  });

  it("marks the update healthy when the watchdog died but the new version is running and active", async () => {
    publish("1.1.0");
    const { u, root } = mk();
    u.run();
    await u.done();
    const next = mk({ ownDir: path.join(root, "versions", "1.1.0") }).u;
    writeStatus(root, { state: "checking-health" }, Date.now() - 10 * 60_000);
    await next.resume();
    expect(readStatus(root)?.state).toBe("healthy");
  });
});

describe("updater interrupted job", () => {
  it.skipIf(process.getuid?.() === 0)("reports a failure it could not write, and writes it once the folder is writable again", async () => {
    publish("1.1.0");
    const root = path.join(dir, "root");
    let lost = false;
    const { u } = mk({
      fetch: async (url, init) => {
        if (lost || !String(url).endsWith(".tar.gz")) return fetch(url, init);
        lost = true;
        chmodSync(updateDir(root), 0o500);
        throw new Error("connection lost");
      },
    });
    try {
      u.run();
      await u.done();
      expect(u.status()).toMatchObject({ state: "failed", errorCode: "install" });
    } finally {
      chmodSync(updateDir(root), 0o755);
    }
    await u.resume();
    expect(readStatus(root)).toMatchObject({ state: "failed", errorCode: "install" });
    expect(u.run()).toMatchObject({ ok: true, started: true });
    await u.done();
  });

  async function failUnwritten() {
    publish("1.1.0");
    const root = path.join(dir, "root");
    const blocker = path.join(updateDir(root), `status.json.${process.pid}.tmp`);
    const o: Partial<UpdaterDeps> = {
      wolves: { names: () => ["wolfa"], busy: async () => true },
      sleep: async () => {
        mkdirSync(blocker);
        throw new Error("boom");
      },
    };
    const { u } = mk(o);
    u.run();
    await u.done();
    expect(readStatus(root)?.state).toBe("waiting-idle");
    return { u, root, o, unblock: () => rmSync(blocker, { recursive: true }) };
  }

  it("writes a held failure over waiting-idle on resume, so a restarted process does not retry it", async () => {
    const { u, root, o, unblock } = await failUnwritten();
    unblock();
    await u.resume();
    expect(readStatus(root)).toMatchObject({ state: "failed", errorCode: "install" });
    expect(mk(o).u.run({ trigger: "auto" })).toMatchObject({ ok: true, started: false });
  });

  it("refuses an automatic run while a failure is only held in memory", async () => {
    const { u } = await failUnwritten();
    expect(u.run({ trigger: "auto" })).toMatchObject({ ok: true, started: false });
    await u.done();
  });

  it("lets a newer status from another process win over a held failure", async () => {
    const { u, root, unblock } = await failUnwritten();
    unblock();
    writeStatus(root, { state: "healthy" }, Date.now() + 1000);
    expect(u.status()?.state).toBe("healthy");
    await u.resume();
    expect(readStatus(root)?.state).toBe("healthy");
  });

  it("marks a download left behind by a stopped process as failed, but not while its lock is held", async () => {
    const { u, root } = mk();
    writeStatus(root, { state: "downloading" });
    const release = acquireLock(root)!;
    await u.resume();
    expect(readStatus(root)?.state).toBe("downloading");
    release();
    await u.resume();
    expect(readStatus(root)).toMatchObject({ state: "failed", errorCode: "interrupted" });
  });
});

describe("bundle safety", () => {
  it("refuses a sha256 that differs from the manifest", async () => {
    publish("1.1.0", [], "0".repeat(64));
    const { u, root } = mk();
    await failedWith(u, root, "checksum");
  });
  it("refuses a bundle that does not match its .sha256 file", async () => {
    publish("1.1.0");
    sha256File = "1".repeat(64);
    const { u, root } = mk();
    await failedWith(u, root, "checksum");
  });
  it("refuses a bundle that does not match GitHub's digest", async () => {
    publish("1.1.0");
    const { u, root } = mk({ digest: async () => "2".repeat(64) });
    await failedWith(u, root, "checksum");
  });
  it("refuses an http manifest url that is not loopback", async () => {
    const { u, root } = mk({ manifestUrl: () => "http://example.com/manifest.json" });
    await failedWith(u, root, "manifest");
  });
  it("refuses the 127.0.0.1.evil.com lookalike as a bundle url (it is not loopback)", async () => {
    manifest = { bundle: { version: "1.1.0", url: "http://127.0.0.1.evil.com/1.1.0.tar.gz", sha256: "a".repeat(64) } };
    const { u, root } = mk();
    await failedWith(u, root, "download");
  });
  it("refuses a download redirected to another host", async () => {
    manifest = { bundle: { version: "1.1.0", url: `${base}/redir.tar.gz`, sha256: "a".repeat(64) } };
    const { u, root } = mk();
    await failedWith(u, root, "download");
  });
  it("refuses a bundle whose own version differs from the manifest", async () => {
    publish("1.1.0");
    bundles["1.1.0"] = makeTar("9.9.9");
    manifest = { bundle: { version: "1.1.0", url: `${base}/1.1.0.tar.gz`, sha256: bundles["1.1.0"].sha } };
    const { u, root } = mk();
    await failedWith(u, root, "version");
  });

  const hostile: [string, Buffer[]][] = [
    ["a ../ path", [tarEntry("../evil", { content: "x" })]],
    ["an absolute path", [tarEntry("/tmp/wolfpack-evil", { content: "x" })]],
    ["a symlink escaping the stage", [tarEntry("lib", { type: "2", link: "../../../etc" })]],
    ["an absolute symlink", [tarEntry("lib", { type: "2", link: "/etc" })]],
    [
      "a member written through an earlier symlink member",
      [tarEntry("sub/", { type: "5" }), tarEntry("lib", { type: "2", link: "sub" }), tarEntry("lib/x", { content: "x" })],
    ],
    ["a fifo", [tarEntry("pipe", { type: "6" })]],
    ["a relative in-tree symlink", [tarEntry("lib", { type: "2", link: "sub" })]],
    ["a hard link to a file in the bundle", [tarEntry("bin/a", { content: "x" }), tarEntry("bin/b", { type: "1", link: "bin/a" })]],
    ["a member name with a newline", [tarEntry("evil\nname", { content: "x" })]],
  ];
  for (const [name, extra] of hostile) {
    it(`refuses a bundle with ${name}, installing nothing`, async () => {
      publish("1.1.0", extra);
      const { u, root } = mk();
      u.run();
      await u.done();
      expect(readStatus(root)).toMatchObject({ state: "failed", errorCode: "tar" });
      expect(cur(root)).toBe("1.0.0");
      expect(existsSync(path.join(root, "versions", "1.1.0"))).toBe(false);
      expect(existsSync("/tmp/wolfpack-evil")).toBe(false);
    });
  }

  it("installs a bundle whose regular file is named like a link line (' -> '), without misreading it as a link", async () => {
    publish("1.1.0", [tarEntry("a -> /etc/passwd", { content: "plain" })]);
    const { u, root } = mk();
    u.run();
    await u.done();
    expect(cur(root)).toBe("1.1.0");
  });

  it("a channel switch stores the new channel once the bundle is healthy, and keeps the old one on rollback", async () => {
    publish("0.9.0");
    let stored: "stable" | "main" = "stable";
    const saved: string[] = [];
    const opts = {
      subscription: () => ({ channel: stored, mode: "button" as const, runtime: "bundle" as const }),
      saveChannel: (c: "stable" | "main") => void (saved.push(c), (stored = c)),
    };
    const a = mk(opts);
    a.u.run({ channel: "main" });
    await a.u.done();
    expect(stored).toBe("stable"); // installed and restarting, not yet healthy: nothing stored
    writeStatus(a.root, { state: "rolled-back", rolledBack: true });
    a.u.status();
    expect(saved).toEqual([]); // rolled back: the old channel stays
    writeStatus(a.root, { state: "healthy" });
    a.u.status();
    expect(saved).toEqual(["main"]);
    a.u.status();
    expect(saved).toEqual(["main"]); // stored once
  });

  it("previous() is null when the previous link points at a version that is gone", async () => {
    publish("1.1.0");
    const { u, root } = mk();
    u.run();
    await u.done();
    expect(u.previous()).toBe("1.0.0");
    rmSync(path.join(root, "versions", "1.0.0"), { recursive: true });
    expect(u.previous()).toBeNull();
  });
});

describe("updater waiting for busy wolves", () => {
  it("lists what each busy wolf runs, follows it while it waits, and caps the count and the title", async () => {
    publish("1.1.0");
    const seen: unknown[] = [];
    let look = 0;
    const many = [1, 2, 3, 4].map((n) => ({ title: `job-${n}` }));
    const wolves = {
      names: () => ["wolfa", "wolfb"],
      busy: async (n: string) => {
        if (n === "wolfa") return look === 0 ? [{ title: "x".repeat(200), subagent: true }] : look === 1 ? many : false;
        return look === 0 ? [] : false; // an older wolfd: busy, nothing named
      },
    };
    const { u, root } = mk({
      wolves,
      sleep: async () => {
        const s = readStatus(root)!;
        seen.push([s.waitingOn, s.waitingMore]);
        look++;
      },
    });
    u.run();
    await u.done();
    expect(seen).toEqual([
      [[{ wolf: "wolfa", what: `${"x".repeat(59)}…`, subagent: true }, { wolf: "wolfb" }], 0],
      [
        [
          { wolf: "wolfa", what: "job-1" },
          { wolf: "wolfa", what: "job-2" },
          { wolf: "wolfa", what: "job-3" },
        ],
        1,
      ],
    ]);
    expect(launched).toHaveLength(1);
  });

  it.each([
    ["button", "retries"],
    ["off", "stays"],
  ] as const)("marks the update blocked at the time limit (mode %s: %s)", async (mode, blocked) => {
    publish("1.1.0");
    const { u, root } = mk({
      wolves: { names: () => ["wolfa"], busy: async () => [{ title: "build-check" }] },
      subscription: () => ({ channel: "stable", mode, runtime: "bundle" }),
      idleTimeoutMs: 0,
    });
    u.run();
    await u.done();
    expect(readStatus(root)).toMatchObject({ state: "waiting-idle", blocked, waitingOn: [{ wolf: "wolfa", what: "build-check" }] });
  });

  it("keeps waiting when a wolf is busy again just before the switch, up to the same deadline", async () => {
    publish("1.1.0");
    const looks = [true, false];
    let t = 0;
    const { u, root } = mk({
      wolves: { names: () => ["wolfa"], busy: async () => looks.shift() ?? true },
      now: () => t,
      sleep: async (ms) => void (t += ms),
      idleTimeoutMs: 15_000,
      idlePollMs: 10_000,
    });
    u.run();
    await u.done();
    expect(t).toBe(20_000);
    expect(launched).toHaveLength(0);
    expect(readStatus(root)).toMatchObject({ state: "waiting-idle", blocked: "retries" });
  });

  it("force ends the running wait at once, without a second job, but not for another channel", async () => {
    publish("1.1.0");
    const { u, root } = mk({ wolves: { names: () => ["wolfa"], busy: async () => true }, sleep: () => new Promise<void>(() => {}) });
    u.run();
    await vi.waitFor(() => expect(readStatus(root)?.state).toBe("waiting-idle"));
    expect(u.run({ force: true, channel: "main" })).toMatchObject({ ok: false, code: "update_busy" });
    expect(u.run({ force: true })).toMatchObject({ ok: true });
    await u.done();
    expect(launched).toHaveLength(1);
    expect(readStatus(root)).toMatchObject({ state: "restarting", channel: "stable" });
  });

  it.each([
    ["off", "stable", "button"],
    ["button", "main", "channel"],
  ] as const)("subscription.set (%s, %s) decides what a later update does with a blocked switch to main", async (mode, channel, trigger) => {
    publish("1.1.0");
    let busy = true;
    const { u, root } = mk({ wolves: { names: () => ["wolfa"], busy: async () => busy }, idleTimeoutMs: 0 });
    u.run({ channel: "main" });
    await u.done();
    const runner = createCommandRunner({ updater: u, subscription: { file: path.join(dir, "release-channel.json") } });
    expect(await runner.handle({ t: "cmd", id: "c1", kind: "subscription.set", args: { channel, mode } })).toMatchObject({ ok: true });
    busy = false;
    u.run({ trigger: "button" });
    await u.done();
    expect(readStatus(root)).toMatchObject({ state: "restarting", trigger });
  });

  it.each([
    ["off", undefined, "stays"],
    ["off", "retries", "stays"],
    ["button", "stays", "retries"],
  ] as const)("reads a wait nobody runs by the mode now (mode %s, saved %s: %s)", (mode, saved, blocked) => {
    const { u, root } = mk({ subscription: () => ({ channel: "stable", mode, runtime: "bundle" }) });
    writeStatus(root, { state: "waiting-idle", pendingIdle: true, ...(saved ? { blocked: saved } : {}) });
    expect(u.status()).toMatchObject({ state: "waiting-idle", blocked });
  });

  it("keeps the channel of a blocked switch when it is started again without one", async () => {
    publish("1.1.0");
    let busy = true;
    const { u, root } = mk({ wolves: { names: () => ["wolfa"], busy: async () => busy }, idleTimeoutMs: 0 });
    u.run({ channel: "main" });
    await u.done();
    busy = false;
    u.run({ trigger: "button" });
    await u.done();
    expect(readStatus(root)).toMatchObject({ state: "restarting", trigger: "channel", channel: "main" });
  });
});

const MIN = 60_000;

interface FakeSpec {
  drains?: boolean;
  work?: (t: number) => DrainWait[];
  silent?: (t: number) => boolean;
  undrainFails?: number;
}

function fleet(specs: Record<string, FakeSpec>) {
  const clock = { t: 0 };
  const puts: { wolf: string; id: string; hold: string; lease: number; limit?: number; t: number }[] = [];
  const undrained: { wolf: string; id: string; t: number }[] = [];
  const work = (n: string) => specs[n]!.work?.(clock.t) ?? [];
  const seen: Record<string, DrainWait[]> = {};
  const wolves: Wolves = {
    names: () => Object.keys(specs),
    busy: async (n) => {
      if (specs[n]!.silent?.(clock.t)) return seen[n]?.length ? seen[n]!.map((w) => ({ ...(w.title ? { title: w.title } : {}) })) : true;
      seen[n] = work(n);
      return work(n).length > 0 ? work(n).map((w) => ({ ...(w.title ? { title: w.title } : {}) })) : false;
    },
    drain: async (n, r) => {
      puts.push({ wolf: n, id: r.id, hold: r.hold, lease: r.leaseSeconds, limit: r.limitSeconds, t: clock.t });
      if (specs[n]!.silent?.(clock.t)) throw new Error("timeout");
      if (!specs[n]!.drains) return "unsupported";
      const waiting = (seen[n] = work(n));
      const state = r.hold === "all" && waiting.length === 0 ? "drained" : "waiting";
      return { draining: true, id: r.id, hold: r.hold, state, deadline: 0, waiting, held: 0 };
    },
    undrain: async (n, id) => {
      if (specs[n]!.undrainFails && specs[n]!.undrainFails-- > 0) throw new Error("timeout");
      undrained.push({ wolf: n, id, t: clock.t });
    },
  };
  const deps = {
    wolves,
    now: () => clock.t,
    sleep: async (ms: number) => {
      clock.t += ms;
      await new Promise((r) => setImmediate(r));
    },
  };
  const holds = (wolf: string) =>
    puts.filter((p) => p.wolf === wolf).reduce<[string, number][]>((all, p) => (all.at(-1)?.[0] === p.hold ? all : [...all, [p.hold, p.t]]), []);
  return { clock, puts, undrained, deps, holds };
}

const until =
  (end: number, ...waits: DrainWait[]) =>
  (t: number) =>
    t < end ? waits : [];
const loop: DrainWait = { kind: "loop", title: "nightly" };
const command: DrainWait = { kind: "command", what: "bash", title: "fix the build" };

async function update(o: Partial<UpdaterDeps>) {
  publish("1.1.0");
  const m = mk(o);
  m.u.run();
  await m.u.done();
  return m;
}

describe("updater draining wolves", () => {
  it("holds loop runs while one is left, then everything, and restarts once every wolf is drained", async () => {
    const f = fleet({ a: { drains: true, work: until(20_000, loop) }, b: { drains: true, work: until(50_000, command) } });
    await update(f.deps);
    expect(f.holds("a")).toEqual([
      ["loops", 0],
      ["all", 20_000],
    ]);
    expect(f.holds("b")).toEqual(f.holds("a"));
    expect(f.clock.t).toBe(50_000);
    expect(launched).toHaveLength(1);
    expect(f.puts.filter((p) => p.wolf === "a").map((p) => [p.t, p.lease])).toEqual([
      [0, 60],
      [10_000, 60],
      [20_000, 60],
      [20_000, 60],
      [30_000, 60],
      [40_000, 60],
      [50_000, 60],
      [50_000, 900],
    ]);
    expect(new Set(f.puts.map((p) => p.id)).size).toBe(1);
    expect(f.puts[0]!.limit).toBe(1800);
    expect(f.undrained).toEqual([]);
  });

  it("restarts at once when nothing runs, after holding every wolf", async () => {
    const f = fleet({ a: { drains: true } });
    await update(f.deps);
    expect(f.clock.t).toBe(0);
    expect(f.puts.map((p) => [p.hold, p.lease])).toEqual([
      ["loops", 60],
      ["all", 60],
      ["all", 900],
    ]);
    expect(launched).toHaveLength(1);
  });

  it("keeps chats going while a wolf without drain support is busy", async () => {
    const f = fleet({ old: { work: until(40_000, command) }, new: { drains: true } });
    await update(f.deps);
    expect(f.holds("new")).toEqual([
      ["loops", 0],
      ["all", 40_000],
    ]);
    expect(f.clock.t).toBe(40_000);
    expect(launched).toHaveLength(1);
  });

  it("stops holding everything again when an old wolf turns busy", async () => {
    const f = fleet({
      old: { work: (t) => (t >= 10_000 && t < 30_000 ? [command] : []) },
      new: { drains: true, work: until(20_000, command) },
    });
    await update(f.deps);
    expect(f.holds("new")).toEqual([
      ["loops", 0],
      ["all", 0],
      ["loops", 10_000],
      ["all", 30_000],
    ]);
    expect(launched).toHaveLength(1);
  });

  it("holds everything for the last 5 minutes, then restarts over what is left", async () => {
    const f = fleet({ a: { drains: true, work: () => [loop] } });
    await update(f.deps);
    expect(f.holds("a")).toEqual([
      ["loops", 0],
      ["all", 25 * MIN],
    ]);
    expect(f.clock.t).toBe(30 * MIN);
    expect(launched).toHaveLength(1);
    expect(f.puts.at(-1)).toMatchObject({ hold: "all", lease: 900 });
    expect(f.undrained).toEqual([]);
  });

  it("never interrupts a busy old wolf: at the limit it releases the others and stays pending", async () => {
    const f = fleet({ old: { work: () => [command] }, new: { drains: true } });
    const { root } = await update(f.deps);
    expect(f.holds("new")).toEqual([
      ["loops", 0],
      ["all", 25 * MIN],
    ]);
    expect(launched).toHaveLength(0);
    expect(f.undrained).toEqual([{ wolf: "new", id: f.puts[0]!.id, t: 30 * MIN }]);
    expect(readStatus(root)).toMatchObject({ state: "waiting-idle", pendingIdle: true, blocked: "retries" });
  });

  it("interrupts a wolf that drains but stopped answering once the limit is reached", async () => {
    const f = fleet({ a: { drains: true, work: () => [command], silent: (t) => t > 0 } });
    await update(f.deps);
    expect(f.clock.t).toBe(30 * MIN);
    expect(launched).toHaveLength(1);
  });

  it("leaves the update pending when a wolf that never answered counts as busy", async () => {
    const f = fleet({ a: { drains: true, silent: () => true } });
    const { root } = await update(f.deps);
    expect(launched).toHaveLength(0);
    expect(readStatus(root)).toMatchObject({ state: "waiting-idle", blocked: "retries", waitingOn: [{ wolf: "a" }] });
  });

  it("goes back to waiting when a wolf is not drained at the last check", async () => {
    const f = fleet({ a: { drains: true } });
    const drain = f.deps.wolves.drain!;
    let late = true;
    f.deps.wolves.drain = async (n, r) => {
      const s = await drain(n, r);
      if (r.leaseSeconds !== 900 || !late || s === "unsupported" || !s.draining) return s;
      late = false;
      return { ...s, state: "waiting", waiting: [command] };
    };
    await update(f.deps);
    expect(f.clock.t).toBe(10_000);
    expect(f.puts.filter((p) => p.lease === 900)).toHaveLength(2);
    expect(launched).toHaveLength(1);
  });

  it("releases the wolves when the update fails", async () => {
    launchResult = { ok: false, error: "no systemd-run" };
    const f = fleet({ a: { drains: true }, b: { drains: true }, old: {} });
    const { root } = await update(f.deps);
    expect(readStatus(root)).toMatchObject({ state: "failed", errorCode: "spawn" });
    expect(f.undrained.map((u) => u.wolf).sort()).toEqual(["a", "b"]);
  });

  it("releases the wolves when the switch itself fails", async () => {
    publish("1.1.0");
    const f = fleet({ a: { drains: true } });
    const { u, root } = mk(f.deps);
    mkdirSync(path.join(root, "previous", "in-the-way"), { recursive: true });
    u.run();
    await u.done();
    expect(readStatus(root)).toMatchObject({ state: "failed", errorCode: "install" });
    expect(launched).toHaveLength(0);
    expect(f.undrained.map((x) => x.wolf)).toEqual(["a"]);
  });

  it("releases the wolves when workerd closes during the wait, and never restarts", async () => {
    publish("1.1.0");
    const f = fleet({ a: { drains: true, work: () => [command] } });
    const { u, root } = mk({ ...f.deps, sleep: () => new Promise<void>(() => {}) });
    u.run();
    await vi.waitFor(() => expect(readStatus(root)?.state).toBe("waiting-idle"));
    await u.close();
    expect(f.undrained.map((x) => x.wolf)).toEqual(["a"]);
    await u.done();
    expect(f.puts).toHaveLength(2);
    expect(launched).toHaveLength(0);
  });

  it("keeps the hold when workerd is closed by the update's own restart", async () => {
    const f = fleet({ a: { drains: true } });
    const { u } = await update(f.deps);
    await u.close();
    expect(f.undrained).toEqual([]);
  });

  it("Restart now skips the wait without releasing the wolves", async () => {
    publish("1.1.0");
    const f = fleet({ a: { drains: true, work: () => [command] } });
    const { u, root } = mk({ ...f.deps, sleep: () => new Promise<void>(() => {}) });
    u.run();
    await vi.waitFor(() => expect(readStatus(root)?.state).toBe("waiting-idle"));
    expect(u.run({ force: true })).toMatchObject({ ok: true });
    await u.done();
    expect(launched).toHaveLength(1);
    expect(f.undrained).toEqual([]);
  });

  it("Restart now renews the hold so held work does not start while the machine restarts", async () => {
    publish("1.1.0");
    const f = fleet({ a: { drains: true, work: () => [loop] } });
    const { u } = mk({ ...f.deps, sleep: () => new Promise<void>(() => {}) });
    u.run();
    await vi.waitFor(() => expect(f.puts).toHaveLength(1));
    u.run({ force: true });
    await u.done();
    expect(f.puts.at(-1)).toMatchObject({ hold: "all", lease: 900 });
    expect(launched).toHaveLength(1);
  });

  it("gives the wolves a fresh chance to drain when the machine slept past the limit", async () => {
    const f = fleet({ a: { drains: true, work: () => [command] } });
    const sleep = f.deps.sleep;
    let slept = false;
    f.deps.sleep = async (ms) => {
      await sleep(slept ? ms : 40 * MIN);
      slept = true;
    };
    await update(f.deps);
    expect(f.clock.t).toBe(41 * MIN);
    expect(launched).toHaveLength(1);
  });

  it("keeps trying to release a wolf held for the restart when the restart fails to start", async () => {
    launchResult = { ok: false, error: "no systemd-run" };
    const f = fleet({ a: { drains: true, undrainFails: 3 } });
    await update(f.deps);
    expect(f.undrained.map((x) => x.wolf)).toEqual(["a"]);
    expect(f.clock.t).toBeLessThanOrEqual(MIN);
  });

  it("Restart now pressed before the wait began asks no wolf to drain", async () => {
    publish("1.1.0");
    const f = fleet({ a: { drains: true, work: () => [command] } });
    const { u } = mk(f.deps);
    u.run();
    expect(u.run({ force: true })).toMatchObject({ ok: true });
    await u.done();
    expect(launched).toHaveLength(1);
    expect(f.puts).toEqual([]);
  });

  it("keeps the hold while it installs a newer release found during the wait", async () => {
    const f = fleet({ a: { drains: true, work: until(10_000, command) } });
    const sleep = f.deps.sleep;
    f.deps.sleep = async (ms) => {
      await sleep(ms);
      publish("1.2.0");
    };
    const { root } = await update(f.deps);
    expect(cur(root)).toBe("1.2.0");
    expect(f.undrained).toEqual([]);
    expect(new Set(f.puts.map((p) => p.id)).size).toBe(1);
    expect(f.puts.filter((p) => p.lease === 900)).toHaveLength(2);
  });

  it("says what each wolf is finishing and when it will be interrupted, without a command's text", async () => {
    const f = fleet({
      a: { drains: true, work: () => [{ kind: "command", what: "rm -rf build", title: "x".repeat(200), subagent: true }, loop] },
    });
    let seen: UpdateStatus | undefined;
    const root = path.join(dir, "root");
    const sleep = f.deps.sleep;
    f.deps.sleep = async (ms) => {
      seen ??= readStatus(root);
      await sleep(ms);
    };
    await update(f.deps);
    expect(seen!.waitingOn).toEqual([
      { wolf: "a", kind: "command", title: `${"x".repeat(59)}…`, subagent: true },
      { wolf: "a", kind: "loop", title: "nightly" },
    ]);
    expect(seen!.waitingUntil).toBe("1970-01-01T00:30:00.000Z");
    const state = toUpdateState(seen, { host: "h", current: "1.0.0", channel: "stable", auto: false });
    const reported = InventoryUpdateStateSchema.parse(state);
    expect(reported).toMatchObject({ phase: "waiting-idle", waitingUntil: "1970-01-01T00:30:00.000Z", waitingOn: seen!.waitingOn });
  });

  it("names no interrupt time while a busy old wolf would keep the update pending", async () => {
    const f = fleet({ old: { work: () => [command] } });
    const seen: (string | undefined)[] = [];
    const sleep = f.deps.sleep;
    f.deps.sleep = async (ms) => {
      seen.push(readStatus(path.join(dir, "root"))?.waitingUntil);
      await sleep(ms);
    };
    await update({ ...f.deps, idleTimeoutMs: 10_000 });
    expect(seen).toEqual([undefined]);
  });
});
