// wolfpack-test: no-cache
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ServiceAdapter } from "./adapters.js";
import { runRootUpdate, seedRoot } from "./root-oneshot.js";
import { readStatus } from "./status.js";

let dir = "";
let server: Server;
let base = "";
let tarball = Buffer.alloc(0);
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
  server = createServer((req, res) => {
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
});
