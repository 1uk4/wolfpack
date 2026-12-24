// wolfpack-test: no-cache
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ServiceAdapter } from "./adapters.js";
import { createUpdater, type Updater, type UpdaterDeps } from "./updater.js";
import { readStatus } from "./status.js";

let dir = "";
let server: Server;
let base = "";
let bundles: Record<string, { buf: Buffer; sha: string }> = {};
let manifest: { bundle?: unknown } = {};
let restarts = 0;
let active = true;

function makeBundle(version: string): { buf: Buffer; sha: string } {
  const src = mkdtempSync(path.join(dir, "src-"));
  writeFileSync(path.join(src, "versions.json"), JSON.stringify({ schema: 1, version }));
  const out = path.join(dir, `b-${version}.tar.gz`);
  execFileSync("tar", ["-czf", out, "-C", src, "."]);
  const buf = readFileSync(out);
  return { buf, sha: createHash("sha256").update(buf).digest("hex") };
}
function publish(version: string, sha?: string): void {
  const b = (bundles[version] ??= makeBundle(version));
  manifest = { bundle: { version, url: `${base}/${version}.tar.gz`, sha256: sha ?? b.sha } };
}

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "updater-"));
  bundles = {};
  restarts = 0;
  active = true;
  server = createServer((req, res) => {
    const m = /^\/(.+)\.tar\.gz(\.sha256)?$/.exec(req.url ?? "");
    if (req.url === "/manifest.json") return void res.end(JSON.stringify(manifest));
    const b = m && bundles[m[1]!];
    if (!b) return void res.writeHead(404).end();
    res.end(m![2] ? `${b.sha}  x\n` : b.buf);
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
  restartCommands: () => [],
  isActive: async () => active,
};

function mk(o: Partial<UpdaterDeps> = {}): { u: Updater; root: string } {
  const root = path.join(dir, "root");
  mkdirSync(path.join(root, "wolfpack"), { recursive: true });
  writeFileSync(path.join(root, "wolfpack", "versions.json"), JSON.stringify({ schema: 1, version: "1.0.0" }));
  const u = createUpdater({
    root,
    adapter,
    manifestUrl: () => `${base}/manifest.json`,
    subscription: () => ({ channel: "stable", mode: "button", runtime: "bundle" }),
    ownDir: path.join(root, "wolfpack"),
    digest: async () => undefined,
    spawnDetached: () => void restarts++,
    sleep: async () => {},
    ...o,
  });
  return { u, root };
}
const cur = (root: string) => path.basename(readlinkSync(path.join(root, "wolfpack")));

describe("updater", () => {
  it("installs a verified bundle, converts the plain dir, and switches the symlink", async () => {
    publish("1.1.0");
    const { u, root } = mk();
    expect(u.run().ok).toBe(true);
    await u.done();
    expect(lstatSync(path.join(root, "wolfpack")).isSymbolicLink()).toBe(true);
    expect(cur(root)).toBe("1.1.0");
    expect(path.basename(readlinkSync(path.join(root, "previous")))).toBe("1.0.0");
    expect(readStatus(root)).toMatchObject({ state: "restarting", from: "1.0.0", to: "1.1.0" });
    expect(restarts).toBe(1);
  });

  it("refuses a bundle whose sha256 differs from the manifest and keeps the old version", async () => {
    publish("1.1.0", "0".repeat(64));
    const { u, root } = mk();
    u.run();
    await u.done();
    expect(readStatus(root)).toMatchObject({ state: "failed" });
    expect(existsSync(path.join(root, "versions", "1.1.0"))).toBe(false);
    expect(restarts).toBe(0);
  });

  it("refuses a lower version unless the run is a channel switch", async () => {
    publish("0.9.0");
    const a = mk();
    a.u.run();
    await a.u.done();
    expect(readStatus(a.root)?.state).toBe("idle");
    expect(restarts).toBe(0);
    rmSync(path.join(dir, "root"), { recursive: true });
    const b = mk();
    b.u.run({ channel: "main" });
    await b.u.done();
    expect(cur(b.root)).toBe("0.9.0");
  });

  it("waits for idle (pending) and force restarts at once", async () => {
    publish("1.1.0");
    const busy = { names: () => ["w"], busy: async () => true };
    const a = mk({ wolves: busy, idleTimeoutMs: 0, now: () => Date.now() });
    a.u.run();
    await a.u.done();
    expect(readStatus(a.root)).toMatchObject({ state: "waiting-idle", pendingIdle: true });
    expect(restarts).toBe(0);
    const f = mk({ wolves: busy });
    f.u.run({ force: true });
    await f.u.done();
    expect(readStatus(f.root)?.state).toBe("restarting");
    expect(restarts).toBe(1);
  });

  it("rolls back when the new version never becomes healthy", async () => {
    publish("1.1.0");
    const { u, root } = mk();
    u.run();
    await u.done();
    // the new process starts from versions/1.1.0 and the unit is not active
    active = false;
    let t = 0;
    const next = createUpdater({
      root,
      adapter,
      manifestUrl: () => "",
      subscription: () => ({ channel: "stable", mode: "button", runtime: "bundle" }),
      ownDir: path.join(root, "versions", "1.1.0"),
      spawnDetached: () => void restarts++,
      sleep: async () => {},
      now: () => (t += 100_000),
    });
    await next.resume();
    expect(cur(root)).toBe("1.0.0");
    expect(readStatus(root)).toMatchObject({ state: "rolled-back", rolledBack: true });
  });

  it("refuses in source mode with a pointer to wolfpack runtime update", () => {
    const { u } = mk({ subscription: () => ({ channel: "stable", mode: "button", runtime: "source" }) });
    const r = u.run();
    expect(r).toMatchObject({ ok: false, code: "unsupported" });
    expect((r as { message: string }).message).toContain("wolfpack runtime update");
  });
});
