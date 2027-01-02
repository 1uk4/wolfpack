import { helperTokenSealContext, seal } from "@wolfpack/client/runtime";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import {
  chmodSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EnrolAnswerSchema } from "./enrol-answer.js";
import { canonicalJson, helperKeySealContext, signedBytes } from "./statement.js";

const SRC = fileURLToPath(new URL(".", import.meta.url));
const SECRET = "sk-very-secret-value";
const ARG = "argument-that-must-not-be-logged";
const DEFINITION = "d".repeat(64);
const hub = generateKeyPairSync("ed25519");

let tools: string;
beforeAll(async () => {
  tools = mkdtempSync(join(tmpdir(), "wfh-bin-"));
  const bundle = { bundle: true, platform: "node" as const, format: "esm" as const, logLevel: "silent" as const };
  await build({ ...bundle, entryPoints: [join(SRC, "main.ts")], outfile: join(tools, "helper.mjs") });
  const contents = `import { run } from "./run.js";
    await run(process.argv.slice(2), { tool: async (c) => ({ definition: "${DEFINITION}", run: async (args) => ({ service: c.service, args }) }) });`;
  await build({ ...bundle, stdin: { contents, resolveDir: SRC, loader: "ts" }, outfile: join(tools, "fake.mjs") });
  writeFileSync(
    join(tools, "kill.mjs"),
    `import fs from "node:fs";
     import { syncBuiltinESMExports } from "node:module";
     const [name, nth, when] = process.env.KILL_AT.split(":");
     const real = fs[name];
     let calls = 0;
     fs[name] = (...a) => {
       const hit = ++calls === Number(nth);
       if (hit && when === "before") process.kill(process.pid, "SIGKILL");
       const out = real(...a);
       if (hit && when === "after") process.kill(process.pid, "SIGKILL");
       return out;
     };
     syncBuiltinESMExports();`,
  );
  // A disk with no free block or inode: nothing new can be created and no file can grow.
  writeFileSync(
    join(tools, "full.mjs"),
    `import fs from "node:fs";
     import { syncBuiltinESMExports } from "node:module";
     const full = () => { throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" }); };
     const { openSync, writeSync, writeFileSync, fstatSync, existsSync } = fs;
     fs.openSync = (path, flags = "r", ...rest) => {
       const creates = typeof flags === "number" ? flags & fs.constants.O_CREAT : /^[wa]/.test(flags);
       if (creates && !existsSync(path)) full();
       return openSync(path, flags, ...rest);
     };
     fs.writeSync = (fd, data, offset, length, position) => {
       if (fd > 2 && position + length > fstatSync(fd).size) full();
       return writeSync(fd, data, offset, length, position);
     };
     fs.writeFileSync = (to, data, ...rest) => {
       if (typeof to === "number" ? Buffer.byteLength(data) > fstatSync(to).size : !existsSync(to)) full();
       return writeFileSync(to, data, ...rest);
     };
     syncBuiltinESMExports();`,
  );
  writeFileSync(
    join(tools, "nosync.mjs"),
    `import fs from "node:fs";
     import { syncBuiltinESMExports } from "node:module";
     fs.fsyncSync = () => { throw Object.assign(new Error("input/output error"), { code: "EIO" }); };
     syncBuiltinESMExports();`,
  );
});
afterAll(() => rmSync(tools, { recursive: true, force: true }));

let dir: string;
let child: ChildProcess | undefined;
let output = "";
let version = 0;

const path = (...p: string[]) => join(dir, ...p);
const flags = (owner: number) =>
  ["--config", path("config.json"), "--state", path("state"), "--run", path("run"), "--groups", path("group")].concat("--config-owner", String(owner));

interface Start {
  bin?: string;
  killAt?: string;
  full?: boolean;
  noSync?: boolean;
  owner?: number;
  confirm?: number | "pipe" | net.Server;
}

// spawn takes a server's descriptor, not the server.
const descriptorOf = (given: number | "pipe" | net.Server) =>
  typeof given === "object" ? (given as unknown as { _handle: { fd: number } })._handle.fd : given;

async function start(command: "init" | "serve", options: Start = {}): Promise<number | null> {
  const { bin = "fake.mjs", killAt = "", full = false, noSync = false, owner = process.getuid!(), confirm } = options;
  const loaded = [killAt ? "kill.mjs" : "", full ? "full.mjs" : "", noSync ? "nosync.mjs" : ""].filter(Boolean);
  const preload = loaded.flatMap((name) => ["--import", join(tools, name)]);
  const args = [...preload, join(tools, bin), command, ...flags(owner), ...(confirm === undefined ? [] : ["--confirm-fd", "3"])];
  const stdio: (number | "pipe")[] = ["pipe", "pipe", "pipe", ...(confirm === undefined ? [] : [descriptorOf(confirm)])];
  const p = spawn(process.execPath, args, { env: { KILL_AT: killAt }, stdio });
  child = p;
  return new Promise((resolve) => {
    p.stdout!.on("data", (d) => {
      output += d;
      if (/helper (ready|refuses)/.test(String(d))) resolve(null);
    });
    p.stderr!.on("data", (d) => (output += d));
    p.on("close", (code) => resolve(code));
  });
}

async function startConfirming(options: Start = {}): Promise<void> {
  // In place of the socket systemd makes. Closing a server removes the path it bound, so it is served under another.
  const passed = net.createServer();
  rmSync(path("run", "confirm.sock"), { force: true });
  await new Promise<void>((resolve) => passed.listen(path("made.sock"), resolve));
  renameSync(path("made.sock"), path("run", "confirm.sock"));
  const started = start("serve", { ...options, confirm: passed });
  // At once, so that this process never takes a connection meant for the helper.
  passed.close();
  expect(await started, output).toBeNull();
}

async function stop(): Promise<void> {
  const p = child;
  if (!p || p.exitCode !== null || p.signalCode !== null) return;
  const gone = new Promise((resolve) => p.on("close", resolve));
  p.kill("SIGKILL");
  await gone;
}

function ask(socket: string, message: unknown): Promise<any> {
  return new Promise((resolve) => {
    let got = "";
    const c = net.connect(path("run", socket), () => c.write(`${typeof message === "string" ? message : JSON.stringify(message)}\n`));
    c.on("data", (d) => {
      got += d;
      if (got.includes("\n")) {
        c.destroy();
        resolve(JSON.parse(got));
      }
    });
    c.on("error", () => resolve(undefined));
    c.on("close", () => resolve(undefined));
  });
}
const operator = (message: unknown) => ask("operator.sock", message);
const root = (message: unknown) => ask("confirm.sock", message);
const alpha = (message: unknown) => ask("alpha/helper.sock", message);
const beta = (message: unknown) => ask("beta/helper.sock", message);
const call = { op: "call", service: "posthog", tool: "read", args: { q: ARG } };

function statement(change: object, patch: { changeId?: string; version?: number; issuedAt?: number; expiresAt?: number } = {}) {
  const now = Date.now();
  const text = canonicalJson({
    format: 1,
    hostId: "host-1",
    helperId: "helper-1",
    user: "alpha",
    wolves: ["w-1"],
    version: patch.version ?? version + 1,
    changeId: patch.changeId ?? randomUUID(),
    deviceId: "dv-1",
    issuedAt: patch.issuedAt ?? now,
    expiresAt: patch.expiresAt ?? now + 600_000,
    change,
  });
  return { op: "apply", statement: text, signature: sign(null, signedBytes(text), hub.privateKey).toString("base64url") };
}

async function apply(change: object) {
  const reply = await operator(statement(change));
  expect(reply).toEqual({ ok: true, version: ++version });
}

async function keyChange() {
  const changeId = randomUUID();
  const { publicKey } = await operator({ op: "status" });
  const bound = { service: "posthog", serviceKind: "posthog", address: "https://a.example/mcp", header: "X-Api-Key" };
  const context = helperKeySealContext({ ...bound, hostId: "host-1", user: "alpha", changeId });
  const sealed = await seal(publicKey, { ...context, key: SECRET, issuedAt: Date.now() });
  const change = { kind: "key", sealedSha256: createHash("sha256").update(sealed).digest("hex"), ...bound };
  return { ...statement(change, { changeId }), sealed };
}

const rule = (mode: "off" | "allow" | "ask") => ({
  kind: "rules",
  service: "posthog",
  rules: [mode === "off" ? { tool: "read", mode } : { tool: "read", mode, definition: DEFINITION }],
});

/** A confirmed connection, written into the state. Call it while the helper is down. */
function seed(...more: object[]): void {
  const connection = { kind: "posthog", key: SECRET, address: "https://a.example/mcp", header: "X-Api-Key" };
  const rules = [{ tool: "read", mode: "allow", definition: DEFINITION }, ...more];
  edit({ users: [{ user: "alpha", wolves: ["w-1"], services: [{ service: "posthog", connection, rules }] }] });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "wfh-"));
  output = "";
  version = 0;
  mkdirSync(path("run"));
  const gid = process.getgid!();
  writeFileSync(path("group"), `wfh-alpha:x:${gid}:\nwfh-beta:x:${gid}:\n`);
  const initial = {
    format: 1,
    hostId: "host-1",
    helperId: "helper-1",
    hubKey: hub.publicKey.export({ type: "spki", format: "pem" }),
    wolves: [
      { user: "alpha", wolfIds: ["w-1"] },
      { user: "beta", wolfIds: ["w-2"] },
    ],
  };
  writeFileSync(path("config.json"), JSON.stringify(initial), { mode: 0o644 });
  expect(await start("init"), output).toBe(0);
});
afterEach(async () => {
  await stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("the helper process", () => {
  it("serves each wolf user its own socket with closed modes, and takes changes only from the operator", async () => {
    seed();
    await start("serve");
    const mode = (p: string) => statSync(path(p)).mode & 0o777;
    expect([mode("run/alpha"), mode("run/alpha/helper.sock"), mode("run/operator.sock"), mode("state"), mode("state/state.json")]).toEqual([
      0o750, 0o660, 0o600, 0o700, 0o600,
    ]);
    expect(await alpha(statement(rule("off")))).toEqual({ ok: false, error: "not allowed on this socket" });
    expect(await alpha(call)).toEqual({ ok: true, result: { service: "posthog", args: { q: ARG } } });
    expect(await beta(call)).toEqual({ ok: false, error: "off" });
    expect(await beta({ ...call, user: "alpha", wolf: "w-1" })).toEqual({ ok: false, error: "bad request" });
    expect(await beta({ op: "list" })).toEqual({ ok: true, services: [] });
    expect(await alpha({ op: "list" })).toEqual({
      ok: true,
      services: [{ service: "posthog", kind: "posthog", origin: "https://a.example", connected: true, tools: [{ tool: "read", mode: "allow" }] }],
    });
  });

  it("takes confirmations on the unix socket passed as --confirm-fd, and then serves what was confirmed", async () => {
    await startConfirming();
    const confirm = async (change: object, reply: object) => {
      expect(await operator(change)).toEqual({ ok: true, version: ++version, waiting: true });
      const { stateHash, changes } = await root({ op: "list" });
      const [{ changeId, sha256 }] = changes;
      expect(await root({ op: "approve", changeId, sha256, stateHash, inWolfFiles: false })).toEqual(reply);
    };
    await confirm(await keyChange(), { ok: true, marked: false });
    await confirm(statement(rule("allow")), { ok: true });
    expect(await alpha(call)).toEqual({ ok: true, result: { service: "posthog", args: { q: ARG } } });
    expect(output).not.toContain(SECRET);
  });

  it.each(["a file", "a TCP socket", "a connected socket"])("does not start when --confirm-fd names %s", async (kind) => {
    const tcp = net.createServer();
    if (kind === "a TCP socket") await new Promise<void>((resolve) => tcp.listen(0, "127.0.0.1", resolve));
    const fd = kind === "a file" ? openSync(path("config.json"), "r") : undefined;
    const started = start("serve", { confirm: fd ?? (tcp.listening ? tcp : "pipe") });
    if (tcp.listening) tcp.close();
    if (fd !== undefined) closeSync(fd);
    expect(await started).toBe(1);
    expect(output).toContain("descriptor 3 is not a listening unix socket");
  });

  it("refuses a reject without room for a spare file, and still saves a disconnect", async () => {
    seed();
    await start("serve");
    expect(await operator(statement(rule("allow")))).toMatchObject({ ok: true });
    const tool = { tool: "write", mode: "allow", definition: DEFINITION };
    expect(await operator(statement({ kind: "rules", service: "posthog", rules: [tool] }, { version: 2 }))).toMatchObject({ waiting: true });
    await stop();
    // Room to save a smaller state, none to make the next spare.
    truncateSync(path("state", "state.spare"), statSync(path("state", "state.json")).size);
    await startConfirming({ full: true });
    const [{ changeId }] = (await root({ op: "list" })).changes;
    expect(await root({ op: "reject", changeId })).toEqual({ ok: false, error: "no spare file for the next change" });
    expect(await root({ op: "disconnect", user: "alpha", service: "posthog" })).toEqual({ ok: true });
    expect(await alpha(call)).toEqual({ ok: false, error: "off" });
  });

  it("does not count a spare file of full size that cannot be flushed", async () => {
    await start("serve");
    await stop();
    await start("serve", { noSync: true });
    expect(await operator({ op: "status" })).toMatchObject({ spare: "missing" });
  });

  it("refuses a tool that is off, asks first, is blocked or has changed, and logs neither key nor arguments", async () => {
    seed({ tool: "old", mode: "allow", definition: "e".repeat(64) });
    await start("serve");
    await alpha(call);
    expect(await alpha({ ...call, tool: "old" })).toEqual({ ok: false, error: "tool definition changed" });
    const waits = await keyChange();
    expect(await operator(waits)).toEqual({ ok: true, version: ++version, waiting: true });
    await apply(rule("ask"));
    expect(await alpha(call)).toEqual({ ok: false, error: "needs approval" });
    await apply({ kind: "blocks", blocks: [{ service: "https://a.example" }] });
    expect(await alpha(call)).toEqual({ ok: false, error: "blocked" });
    await apply({ kind: "disconnect", service: "posthog" });
    expect(await alpha(call)).toEqual({ ok: false, error: "off" });
    await alpha({ ...call, service: ARG, tool: SECRET });
    await alpha(`{"op":"call","args":"${ARG}`);
    expect(output).toContain('"tool":"read","outcome":"ok"');
    expect(output).not.toContain(SECRET);
    expect(output).not.toContain(ARG);
    expect(output).not.toContain(waits.sealed);
  });

  it("reaches for the real service as shipped, and never for this machine", async () => {
    let heard = 0;
    const listener = net.createServer((c) => (heard++, c.destroy()));
    await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
    const address = `https://127.0.0.1:${(listener.address() as net.AddressInfo).port}/mcp`;
    const connection = { kind: "posthog", key: SECRET, address, header: "X-Api-Key" };
    const rules = [{ tool: "read", mode: "allow", definition: DEFINITION }];
    edit({ users: [{ user: "alpha", wolves: ["w-1"], services: [{ service: "posthog", connection, rules }] }] });
    await start("serve", { bin: "helper.mjs" });
    expect(await alpha(call)).toEqual({ ok: false, error: "service call failed" });
    expect(heard).toBe(0);
    listener.close();
  });

  it("refuses a replayed, expired or rolled back change after kill -9 and a restart", async () => {
    seed();
    await start("serve");
    const first = statement({ kind: "disconnect", service: "other" });
    expect(await operator(first)).toEqual({ ok: true, version: ++version });
    await apply({ kind: "blocks", blocks: [{ service: "other" }] });
    await stop();
    await start("serve");
    expect(await operator(first)).toEqual({ ok: false, error: "change already used" });
    const late = statement(rule("off"), { issuedAt: Date.now() - 600_000, expiresAt: Date.now() - 1 });
    expect(await operator(late)).toEqual({ ok: false, error: "expired" });
    expect(await operator(statement(rule("off"), { version: 1 }))).toEqual({ ok: false, error: "wrong version" });
    expect(await alpha(call)).toMatchObject({ ok: true });
  });

  it.each([
    ["writeFileSync:1:before", "old"],
    // The first two flushes are the spare file's, at start.
    ["fsyncSync:3:before", "old"],
    ["renameSync:1:before", "old"],
    ["renameSync:1:after", "new"],
    ["fsyncSync:4:before", "new"],
    ["fsyncSync:4:after", "new"],
  ])("keeps the old or the new state when killed at %s", async (killAt, expected) => {
    seed();
    await start("serve");
    await stop();
    await start("serve", { killAt });
    const revoke = statement(rule("off"));
    expect(await operator(revoke)).toBeUndefined();
    await stop();
    await start("serve");
    expect((await operator({ op: "status" })).version).toBe(expected === "old" ? version : version + 1);
    expect((await alpha(call)).ok).toBe(expected === "old");
    expect((await operator(revoke)).ok).toBe(expected === "old");
    expect(await alpha(call)).toEqual({ ok: false, error: "off" });
  });

  it("saves a disconnect on a full disk, keeps it over a restart, and says it has no room for another", async () => {
    seed();
    await start("serve");
    await stop();
    await start("serve", { full: true });
    await apply({ kind: "disconnect", service: "posthog" });
    expect(await operator({ op: "status" })).toMatchObject({ spare: "missing" });
    expect(output).toContain('"reason":"no spare file for the next change"');
    expect(await operator(await keyChange())).toEqual({ ok: false, error: "no spare file for the next change" });
    await stop();
    await start("serve", { full: true });
    expect(await alpha(call)).toEqual({ ok: false, error: "off" });
    const unsaved = { ok: false, error: "state could not be saved" };
    expect(await operator(statement({ kind: "blocks", blocks: [] }))).toEqual(unsaved);
    expect(await alpha(call)).toEqual(unsaved);
    await stop();
    await start("serve");
    expect(await operator({ op: "status" })).not.toHaveProperty("spare");
  });

  it("remakes a missing spare at start, with room for the largest change", async () => {
    seed();
    await start("serve");
    await stop();
    rmSync(path("state", "state.spare"), { force: true });
    await start("serve");
    await stop();
    await start("serve", { full: true });
    expect(await operator(statement(largestRules()))).toEqual({ ok: true, version: 1, waiting: true });
  });

  it.each<[string, () => void, string]>([
    ["missing", () => rmSync(path("state", "state.json")), "state is missing"],
    ["truncated", () => truncateSync(path("state", "state.json"), 20), "state is corrupt or of an unknown format"],
    ["of an unknown format", () => edit({ format: 3 }), "state is corrupt or of an unknown format"],
    [
      "of the older format 1",
      () => {
        const old = { format: 1, helperId: "helper-1", version: 3, used: ["ch-old"], users: [], blocks: [] };
        writeFileSync(path("state", "state.json"), JSON.stringify(old));
      },
      "state is corrupt or of an unknown format",
    ],
    ["another helper's", () => edit({ helperId: "helper-2" }), "state belongs to another helper"],
    ["readable by others", () => chmodSync(path("state", "state.json"), 0o644), "state files are not private to the helper"],
    ["without its private key", () => truncateSync(path("state", "machine-key.pk8"), 0), "private key is corrupt"],
  ])("refuses everything when the state is %s", async (_name, damage, reason) => {
    seed();
    await start("serve");
    await stop();
    damage();
    const kept = () => {
      const names = readdirSync(path("state"));
      return { names, state: names.includes("state.json") ? readFileSync(path("state", "state.json"), "utf8") : undefined };
    };
    const before = kept();
    await start("serve");
    expect(await alpha({ op: "status" })).toEqual({ ok: true, ready: false, reason, user: "alpha" });
    for (const message of [call, { op: "list" }]) expect(await alpha(message)).toEqual({ ok: false, error: reason });
    expect(await operator(statement(rule("allow")))).toEqual({ ok: false, error: reason });
    expect(kept()).toEqual(before);
  });

  it("limits one socket's connections and waiting requests while serving the other, and replaces stale socket files", async () => {
    await start("serve");
    await stop();
    await start("serve");
    const flood = Array.from({ length: 17 }, () => '{"op":"status"}').join("\n");
    expect(await alpha(flood)).toEqual({ ok: false, error: "too many requests" });
    expect(await beta("x".repeat(64 * 1024 + 1))).toEqual({ ok: false, error: "too large" });
    await new Promise((resolve) => setTimeout(resolve, 700));
    const open = () => net.connect(path("run", "alpha/helper.sock")).on("error", () => {});
    const held = Array.from({ length: 32 }, open);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await alpha({ op: "status" })).toBeUndefined();
    expect(await beta({ op: "status" })).toMatchObject({ ready: true });
    for (const c of held) c.destroy();
  });

  it("accepts the largest valid statement", async () => {
    seed();
    await start("serve");
    expect(await operator(statement(largestRules()))).toEqual({ ok: true, version: 1, waiting: true });
  });

  it.each<[string, object]>([
    ["wolves list", { wolves: [{ user: "alpha", wolfIds: ["w-1", "w-3"] }] }],
    ["hub key", { hubKey: generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }) }],
    ["host ID", { hostId: "host-2" }],
  ])("drops waiting changes at start once the %s changed, and keeps them otherwise", async (_name, changed) => {
    const file = path("state", "state.json");
    const stored = () => JSON.parse(readFileSync(file, "utf8")).waiting;
    const { statement: text, signature } = statement(rule("allow"), { expiresAt: Date.now() + 3_600_000 });
    const waiting = [{ statement: text, signature }];
    await start("serve");
    await apply({ kind: "blocks", blocks: [{ service: "mail" }] });
    await stop();
    edit({ waiting });
    await start("serve");
    expect(await operator({ op: "status" })).toMatchObject({ ready: true });
    // A save writes what was read at start, so the entry has to be in memory, not only still in the file.
    await apply({ kind: "blocks", blocks: [{ service: "mail" }, { service: "chat" }] });
    await stop();
    expect(stored()).toEqual(waiting);
    config(changed);
    await start("serve");
    expect(stored()).toEqual([]);
    expect(output).toContain('"reason":"waiting changes dropped: the helper\'s settings changed since they were accepted"');
  });

  it("drops a waiting change it cannot read, and keeps the others and the connections", async () => {
    const file = path("state", "state.json");
    const { statement: text, signature } = statement(rule("allow"), { expiresAt: Date.now() + 3_600_000 });
    const good = { statement: text, signature };
    seed();
    await start("serve");
    await apply({ kind: "blocks", blocks: [{ service: "mail" }] });
    await stop();
    edit({ waiting: [{ ...good, later: true }, good] });
    await start("serve");
    expect(output).toContain('"reason":"a waiting change could not be read and was ignored"');
    expect(await alpha(call)).toMatchObject({ ok: true });
    await apply({ kind: "blocks", blocks: [{ service: "mail" }, { service: "chat" }] });
    expect(JSON.parse(readFileSync(file, "utf8")).waiting).toEqual([good]);
  });

  it.each<[string, () => void, string]>([
    ["writable by others", () => chmodSync(path("config.json"), 0o666), "must be a file owned by"],
    ["in a folder others can write", () => chmodSync(dir, 0o777), "must be a file owned by"],
    [
      "listing a user twice",
      () =>
        config({
          wolves: [
            { user: "alpha", wolfIds: ["w-1"] },
            { user: "alpha", wolfIds: ["w-2"] },
          ],
        }),
      "listed twice",
    ],
    [
      "listing a wolf twice",
      () =>
        config({
          wolves: [
            { user: "alpha", wolfIds: ["w-1"] },
            { user: "beta", wolfIds: ["w-1"] },
          ],
        }),
      "listed twice",
    ],
    [
      "holding a hub key that is not Ed25519",
      () => config({ hubKey: generateKeyPairSync("x25519").publicKey.export({ type: "spki", format: "pem" }) }),
      "not an Ed25519 key",
    ],
  ])("does not start with a config %s", async (_name, damage, message) => {
    damage();
    expect(await start("serve")).toBe(1);
    expect(output).toContain(message);
  });

  it("does not start with a config owned by someone else", async () => {
    const own = process.getuid!();
    expect(await start("serve", { owner: own + 1 })).toBe(1);
    expect(output).toContain("must be a file owned by");
  });

  it.each(["0", "", "0x10"])("does not give a socket to the group id %j", async (gid) => {
    writeFileSync(path("group"), `wfh-alpha:x:${gid}:\nwfh-beta:x:${gid}:\n`);
    expect(await start("serve")).toBe(1);
    expect(output).toContain("group wfh-alpha is missing");
  });

  it("skips only the socket of a user whose group is missing, and says so", async () => {
    writeFileSync(path("group"), `wfh-alpha:x:${process.getgid!()}:\n`);
    expect(await start("serve"), output).toBeNull();
    expect(await alpha({ op: "status" })).toMatchObject({ ready: true });
    expect(await beta({ op: "status" })).toBeUndefined();
    expect((await operator({ op: "status" })).noSocket).toEqual(["beta"]);
    expect(output).toContain('"reason":"no socket, group is missing","target":"beta"');
  });

  it("writes the calls it summed up before it stops on SIGTERM", async () => {
    seed();
    await start("serve");
    for (let i = 0; i < 61; i++) await alpha(call);
    const closed = new Promise((resolve) => child!.on("close", resolve));
    child!.kill("SIGTERM");
    expect(await closed).toBe(0);
    expect(output).toContain('"calls":[{"service":"posthog","tool":"read","outcome":"ok","count":1}]');
  });

  const beta2 = { user: "beta", wolfIds: ["w-2"] };
  it.each<[string, object[]]>([
    ["has another wolf list", [{ user: "alpha", wolfIds: ["w-1", "w-3"] }, beta2]],
    ["is removed", [beta2]],
  ])("drops at start what it stored for a user who %s, so changing back restores nothing", async (_name, wolves) => {
    seed();
    await start("serve");
    const used = statement(rule("off"));
    expect(await operator(used)).toEqual({ ok: true, version: ++version });
    await stop();
    config({ wolves });
    await start("serve");
    expect(output).toContain('"op":"start","outcome":"ok","reason":"user cleared","target":"alpha"');
    await stop();
    config({ wolves: [{ user: "alpha", wolfIds: ["w-1"] }, beta2] });
    await start("serve");
    expect(await alpha({ op: "list" })).toEqual({ ok: true, services: [] });
    expect((await operator({ op: "status" })).version).toBe(version);
    expect(await operator(used)).toEqual({ ok: false, error: "change already used" });
  });

  it("refuses everything when it cannot save that drop", async () => {
    seed();
    await start("serve");
    await stop();
    config({ wolves: [beta2] });
    chmodSync(path("state"), 0o500);
    await start("serve");
    const reply = await beta({ op: "list" });
    chmodSync(path("state"), 0o700);
    expect(reply).toEqual({ ok: false, error: "state could not be saved" });
  });

  it("starts only once, and never initialises over existing state", async () => {
    await start("serve");
    const first = child!;
    expect(await start("serve")).toBe(1);
    expect(await start("init")).toBe(1);
    child = first;
    expect(output).toContain("another helper is already running");
    expect(output).toContain("init never replaces it");
    expect(await alpha({ op: "status" })).toMatchObject({ ready: true });
  });
});

function largestRules() {
  const tool = (i: number) => String(i).padStart(4, "0") + "\ud800".repeat(124);
  const rules = Array.from({ length: 1000 }, (_, i) => ({ tool: tool(i), mode: "allow", definition: "d".repeat(128) }));
  return { kind: "rules", service: "posthog", rules };
}

function edit(patch: object): void {
  const file = path("state", "state.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ...patch }));
}

function config(patch: object): void {
  const file = path("config.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ...patch }));
}

it("answers a waiting change that expired while the helper was off", async () => {
  seed();
  await start("serve");
  const write = { kind: "rules", service: "posthog", rules: [{ tool: "write", mode: "allow", definition: DEFINITION }] };
  const expiresAt = Date.now() + 1500;
  expect(await operator(statement(write, { changeId: "ch-late", expiresAt }))).toMatchObject({ waiting: true });
  await stop();
  await new Promise((resolve) => setTimeout(resolve, expiresAt - Date.now() + 50));
  await start("serve");
  expect(stateNow().outcomes).toMatchObject([{ changeId: "ch-late", outcome: "refused", code: "expired", sent: false }]);
});

const stateNow = () => JSON.parse(readFileSync(path("state", "state.json"), "utf8"));

describe("the helper and its hub", () => {
  let server: Server;
  let url = "";
  let heard: string[] = [];
  const token = "t".repeat(43);
  let moved = false;

  beforeEach(async () => {
    heard = [];
    moved = false;
    server = createServer((req, res) => {
      const request = `${req.method} ${req.url!.split("/").at(-1)}`;
      heard.push(`${request} ${req.headers.authorization ?? ""}`);
      const hubKey = hub.publicKey.export({ type: "spki", format: "pem" });
      let sent = "";
      req
        .on("data", (d) => (sent += d))
        .on("end", async () => {
          if (request === "POST enrol" && moved) return void res.writeHead(307, { Location: "/elsewhere" }).end();
          let body: unknown = request === "GET changes" ? { changes: [], declined: [] } : {};
          if (request === "POST enrol") {
            const { publicKey, ...who } = JSON.parse(sent);
            const sealedToken = await seal(publicKey, { ...helperTokenSealContext(who), key: token, issuedAt: Date.now() });
            body = { hubKey, sealedToken };
          }
          res.end(JSON.stringify(body));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  });
  afterEach(() => {
    server.closeAllConnections();
    server.close();
  });

  function enrolRun(): Promise<{ code: number | null; answer: unknown }> {
    const fingerprint = createHash("sha256")
      .update(hub.publicKey.export({ type: "spki", format: "der" }))
      .digest("hex");
    const p = spawn(process.execPath, [join(tools, "fake.mjs"), "enrol", ...flags(process.getuid!())], { env: {} });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.stdin.end(JSON.stringify({ url, fingerprint, code: "0".repeat(24) }));
    return new Promise((resolve) => p.on("close", (code) => resolve({ code, answer: JSON.parse(out.trim().split("\n").at(-1)!) })));
  }
  async function enrolled(): Promise<string> {
    const { answer } = await enrolRun();
    return (EnrolAnswerSchema.parse(answer) as { helperId: string }).helperId;
  }
  const called = () => heard.filter((r) => r.endsWith(`Bearer ${token}`)).length;
  const quiet = () => new Promise((resolve) => setTimeout(resolve, 500));

  it("does not follow a hub that sends its enrolment elsewhere", async () => {
    moved = true;
    const result = await enrolRun();
    expect(heard).toEqual(["POST enrol "]);
    expect(result).toEqual({ code: 1, answer: { error: "the hub could not be reached" } });
  });

  it("does not enrol while the helper runs", async () => {
    await start("serve");
    const { code, answer } = await enrolRun();
    expect([code, answer]).toEqual([1, { error: "the helper is running; stop it first" }]);
    expect(heard).toEqual([]);
    const shown = spawnSync(process.execPath, [join(tools, "fake.mjs"), "fingerprint", ...flags(process.getuid!())], { env: {} });
    expect(shown.stdout.toString()).toMatch(/^[0-9a-f]{4}(-[0-9a-f]{4}){7}\n$/);
  });

  it.each(["", "renameSync:1:after", "renameSync:2:before", "renameSync:2:after"])(
    "takes a new enrolment over only once the config names it, also when stopped at '%s'",
    async (killAt) => {
      seed();
      const helperId = await enrolled();
      await start("serve");
      expect(await operator({ op: "status" })).toMatchObject({ ready: true, helperId: "helper-1" });
      await quiet();
      expect(called()).toBe(0);
      await stop();
      config({ helperId });
      if (killAt) {
        await start("serve", { killAt });
        await stop();
      }
      await startConfirming();
      expect(await operator({ op: "status" })).toMatchObject({ ready: true, helperId });
      await vi.waitFor(() => expect(called()).toBeGreaterThan(0), 5000);
      expect(await root({ op: "disconnect", user: "alpha", service: "posthog" })).toEqual({ ok: true });
    },
  );

  it("calls the hub at once after a disconnect made on this computer, and not at all once the settings changed", async () => {
    seed();
    config({ helperId: await enrolled() });
    await startConfirming();
    await vi.waitFor(() => expect(heard.filter((r) => r.startsWith("PUT status"))).toHaveLength(1), 5000);
    const before = called();
    await root({ op: "disconnect", user: "alpha", service: "posthog" });
    await vi.waitFor(() => expect(called()).toBeGreaterThan(before), 5000);
    await stop();
    config({ wolves: [{ user: "alpha", wolfIds: ["w-9"] }] });
    const then = called();
    await start("serve");
    await quiet();
    expect(called()).toBe(then);
    expect(output).toContain("not linked");
  });

  it("does not use a stored hub address that enrolling would refuse, and keeps the link", async () => {
    seed();
    config({ helperId: await enrolled() });
    await start("serve");
    await stop();
    const file = path("state", "link.json");
    const stored = readFileSync(file, "utf8").replace("127.0.0.1", "localhost");
    writeFileSync(file, stored);
    const then = called();
    await start("serve");
    await quiet();
    expect(output).toContain("not linked: the stored hub address must start with https://; enrol again. Keys are still held on this computer");
    expect([called(), readFileSync(file, "utf8")]).toEqual([then, stored]);
  });
});

it("confirms, calls, asks first and disconnects with no safety check on the computer", async () => {
  await startConfirming();
  const confirm = async (change: object) => {
    expect(await operator(change)).toEqual({ ok: true, version: ++version, waiting: true });
    const { stateHash, changes } = await root({ op: "list" });
    const [{ changeId, sha256 }] = changes;
    expect(await root({ op: "approve", changeId, sha256, stateHash, inWolfFiles: false })).toMatchObject({ ok: true });
  };
  await confirm(await keyChange());
  await confirm(statement(rule("ask")));
  expect(await alpha(call)).toEqual({ ok: false, error: "needs approval" });
  await confirm(statement(rule("allow")));
  expect(await alpha(call)).toMatchObject({ ok: true });
  expect(await root({ op: "disconnect", user: "alpha", service: "posthog" })).toMatchObject({ ok: true });
  expect(await alpha(call)).toEqual({ ok: false, error: "off" });
});
