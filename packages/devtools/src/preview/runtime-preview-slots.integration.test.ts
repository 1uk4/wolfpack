import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script
import { createSlots } from "./runtime-preview-slots.mjs";

let home: string,
  clock: number,
  alive: Set<number>,
  nextPid: number,
  spawned: { port: number; worktree: string; env: Record<string, string> }[],
  killed: number[],
  leftovers: number[];
const mk = (over: Record<string, unknown> = {}) =>
  createSlots({
    home,
    now: () => clock,
    spawn: (o: { port: number; worktree: string; env: Record<string, string> }) => {
      spawned.push(o);
      const pid = nextPid++;
      alive.add(pid);
      return pid;
    },
    isAlive: (pid: number) => alive.has(pid),
    pidExists: (pid: number) => alive.has(pid),
    kill: (pid: number) => {
      killed.push(pid);
      alive.delete(pid);
    },
    portFree: async () => true,
    servedElsewhere: () => null,
    waitListening: async () => true,
    prepare: () => {},
    reapLeftovers: (slot: { port: number }) => leftovers.push(slot.port),
    lockWaitMs: 50,
    ...over,
    env: { PREVIEW_SLOT_MAX: "2", ...((over.env as object) ?? { WOLFPACK_HUB_TOKEN: "tok-1" }) },
  });

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "slots-"));
  clock = 1_000_000;
  alive = new Set();
  nextPid = 500;
  spawned = [];
  killed = [];
  leftovers = [];
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

describe("agent slots", () => {
  it("gives each worktree its own port from 3231 and reuses it on a second ask", async () => {
    const s = mk();
    expect(await s.get("/wt/a")).toMatchObject({ port: 3231, url: "http://127.0.0.1:3231", reused: false });
    expect((await s.get("/wt/b")).port).toBe(3232);
    clock += 5000;
    expect(await s.get("/wt/a")).toMatchObject({ port: 3231, reused: true });
  });

  it("allows three slots by default and refuses a fourth", async () => {
    const s = mk({ env: { PREVIEW_SLOT_MAX: "" } });
    for (const w of ["a", "b", "c"]) await s.get(`/wt/${w}`);
    await expect(s.get("/wt/d")).rejects.toThrow(/3 slots/);
  });

  it("starts the slot with the hub token and its own port in the environment", async () => {
    await mk().get("/wt/a");
    expect(spawned[0].env).toMatchObject({ WOLFPACK_HUB_TOKEN: "tok-1", PORT: "3231" });
  });

  it("refuses a third worktree, naming the busy slots and how to release one", async () => {
    const s = mk();
    await s.get("/wt/a");
    await s.get("/wt/b");
    await expect(s.get("/wt/c")).rejects.toThrow(/2 slots.*3231.*\/wt\/a.*3232.*\/wt\/b.*slot release/s);
  });

  it("reaps a slot whose pid is dead and frees its port", async () => {
    const s = mk();
    await s.get("/wt/a");
    await s.get("/wt/b");
    alive.delete(500);
    expect((await s.list()).map((x: { port: number }) => x.port)).toEqual([3232]);
    expect((await s.get("/wt/c")).port).toBe(3231);
  });

  it("stops a slot idle past the timeout, and get keeps one alive", async () => {
    const s = mk({ idleMs: 20 * 60_000 });
    await s.get("/wt/a");
    await s.get("/wt/b");
    clock += 15 * 60_000;
    await s.get("/wt/b");
    clock += 10 * 60_000;
    expect(await s.reap()).toEqual([3231]);
    expect(killed).toEqual([500]);
    expect((await s.list()).map((x: { worktree: string }) => x.worktree)).toEqual(["/wt/b"]);
  });

  it("releases by worktree or by port and leaves the other slot running", async () => {
    const s = mk();
    await s.get("/wt/a");
    await s.get("/wt/b");
    expect(await s.release("/wt/a")).toBe(3231);
    expect(await s.release("3232")).toBe(3232);
    expect(killed).toEqual([500, 501]);
    expect(await s.list()).toEqual([]);
    await expect(s.release("/wt/zzz")).rejects.toThrow(/no slot/);
  });

  it("lists port, worktree, pid, start and last use", async () => {
    const s = mk();
    await s.get("/wt/a");
    clock += 1000;
    await s.get("/wt/a");
    expect(await s.list()).toEqual([{ port: 3231, worktree: "/wt/a", pid: 500, startedAt: 1_000_000, lastUsed: 1_001_000, static: true }]);
  });

  it("makes a concurrent get wait for the lock, so two gets never share a port", async () => {
    let inner: Promise<{ port: number }> | undefined;
    const s = mk({
      spawn: () => {
        // another agent's get arrives while this claim is in flight
        alive.add(500);
        inner ??= mk({ lockWaitMs: 2000, spawn: () => (alive.add(501), 501) }).get("/wt/b");
        return 500;
      },
    });
    expect((await s.get("/wt/a")).port).toBe(3231);
    expect((await inner)?.port).toBe(3232);
  });

  it("breaks a lock whose holder process is gone", async () => {
    const lock = path.join(home, ".wolfpack", "preview", "slots.lock");
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, "2147483646:deadbeef"); // no such pid: a crashed command's lock
    expect((await mk().get("/wt/a")).port).toBe(3231);
  });

  it("waits for a fresh lock whose holder is alive", async () => {
    const lock = path.join(home, ".wolfpack", "preview", "slots.lock");
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, `${process.pid}:live`);
    await expect(mk({ lockWaitMs: 100 }).get("/wt/a")).rejects.toThrow(/locked/);
    expect(fs.readFileSync(lock, "utf8")).toBe(`${process.pid}:live`);
  });

  it("breaks a lock older than 60 s whatever its holder (a pid reused after a reboot must not wedge slots)", async () => {
    const lock = path.join(home, ".wolfpack", "preview", "slots.lock");
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, `${process.pid}:reused-pid`); // a live process holds this pid, but not this lock
    const old = (Date.now() - 61_000) / 1000; // file mtimes are real time; the injected clock is only for slot records
    fs.utimesSync(lock, old, old);
    expect((await mk().get("/wt/a")).port).toBe(3231);
  });

  it("does not hold the lock, or return, until the dead runner's leftovers are fully stopped", async () => {
    let finish!: () => void;
    const s = mk({ reapLeftovers: () => new Promise<void>((r) => (finish = r)) });
    await s.get("/wt/a");
    alive.delete(500);
    let done = false;
    const p = s.list().then(() => (done = true));
    await new Promise((r) => setTimeout(r, 30));
    expect(fs.existsSync(path.join(home, ".wolfpack", "preview", "slots.lock"))).toBe(false); // other commands are not kept waiting
    expect(done).toBe(false); // but this one has not claimed it is clean yet
    finish();
    await p;
    expect(done).toBe(true);
  });

  it("still waits for the leftovers to be stopped when the third slot is refused", async () => {
    let finish!: () => void;
    const s = mk({ reapLeftovers: () => new Promise<void>((r) => (finish = r)) });
    const preview = path.join(home, ".wolfpack", "preview");
    fs.mkdirSync(preview, { recursive: true });
    const rec = (port: number, wt: string, pid: number) => ({ port, worktree: wt, pid, startedAt: clock, lastUsed: clock });
    fs.writeFileSync(path.join(preview, "slots.json"), JSON.stringify({ slots: [rec(3231, "/wt/a", 500), rec(3232, "/wt/b", 501), rec(3233, "/wt/c", 502)] }));
    alive.add(501).add(502); // 500 is a dead runner; two live slots fill the cap
    let settled = false;
    const p = s.get("/wt/d").then(
      () => (settled = true),
      (e: Error) => ((settled = true), e.message),
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
    finish();
    expect(await p).toMatch(/2 slots/);
  });

  it("only forgets a record whose pid is held by some other process, and does not touch its group", async () => {
    const s = mk({ isAlive: () => false, pidExists: () => true });
    await s.get("/wt/a");
    expect(await s.list()).toEqual([]);
    expect(leftovers).toEqual([]);
  });
});

describe("agent slots: safety and readiness", () => {
  it("stops what survives a dead runner (its next and workers)", async () => {
    const s = mk();
    await s.get("/wt/a");
    alive.delete(500);
    await s.list();
    expect(leftovers).toEqual([3231]);
  });

  it("skips a port something else is already listening on", async () => {
    const s = mk({ portFree: async (p: number) => p !== 3231 });
    expect((await s.get("/wt/a")).port).toBe(3232);
  });

  it("returns the URL only once next is listening", async () => {
    let up!: (v: boolean) => void;
    const s = mk({ waitListening: () => new Promise<boolean>((r) => (up = r)) });
    let done = false;
    const p = s.get("/wt/a").then((r: unknown) => ((done = true), r));
    await new Promise((r) => setTimeout(r, 30));
    expect(done).toBe(false);
    up(true);
    expect(await p).toMatchObject({ port: 3231 });
  });

  it("says where the log is when next never starts listening", async () => {
    const s = mk({ waitListening: async () => false });
    await expect(s.get("/wt/a")).rejects.toThrow(/3231.*not listening.*slots\/3231\.log/s);
  });

  it("does not remove a lock that another command now holds", async () => {
    const lock = path.join(home, ".wolfpack", "preview", "slots.lock");
    const s = mk({ spawn: () => (fs.writeFileSync(lock, "other:token"), 500) });
    await s.get("/wt/a");
    expect(fs.readFileSync(lock, "utf8")).toBe("other:token");
  });

  it("refuses a worktree whose workspace packages are not built", async () => {
    const wt = path.join(home, "wt");
    fs.mkdirSync(path.join(wt, "apps", "console", "node_modules", "next", "dist", "bin"), { recursive: true });
    fs.writeFileSync(path.join(wt, "apps", "console", "node_modules", "next", "dist", "bin", "next"), "");
    fs.writeFileSync(path.join(wt, "apps", "console", "package.json"), JSON.stringify({ dependencies: { "@wolfpack/client": "*", react: "1" } }));
    fs.mkdirSync(path.join(wt, "packages", "client"), { recursive: true });
    fs.writeFileSync(path.join(wt, "packages", "client", "package.json"), JSON.stringify({ name: "@wolfpack/client", main: "dist/index.js" }));
    const s = mk({ prepare: undefined });
    await expect(s.get(wt)).rejects.toThrow(/@wolfpack\/client.*pnpm build/s);
    fs.mkdirSync(path.join(wt, "packages", "client", "dist"));
    expect((await s.get(wt)).port).toBe(3231);
  });

  it("keeps the hub token out of slots.json and says when there is none", async () => {
    const r = await mk().get("/wt/a");
    expect(fs.readFileSync(path.join(home, ".wolfpack", "preview", "slots.json"), "utf8")).not.toContain("tok-1");
    expect(r.noToken).toBe(false);
    expect((await mk({ env: {} }).get("/wt/b")).noToken).toBe(true);
  });

  it("caps the configurable limit at 4 slots", async () => {
    const s = mk({ env: { PREVIEW_SLOT_MAX: "9" } });
    for (const w of ["a", "b", "c", "d"]) await s.get(`/wt/${w}`);
    await expect(s.get("/wt/e")).rejects.toThrow(/4 slots/);
  });

  it("releases by the worktree's folder name, even after the folder is gone", async () => {
    const s = mk();
    await s.get("/gone/feat-a");
    expect(await s.release("feat-a")).toBe(3231);
  });

  const tokenFile = () => path.join(home, ".wolfpack", "preview", "hub-token");
  const putToken = (text: string, mode: number) => {
    fs.mkdirSync(path.dirname(tokenFile()), { recursive: true });
    fs.writeFileSync(tokenFile(), text, { mode });
    fs.chmodSync(tokenFile(), mode);
  };

  it("takes the hub token from the environment, else from ~/.wolfpack/preview/hub-token (trimmed), and never records it", async () => {
    putToken("file-tok\n", 0o600);
    const fromFile = await mk({ env: {} }).get("/wt/a");
    expect(spawned[0].env.WOLFPACK_HUB_TOKEN).toBe("file-tok");
    const fromEnv = await mk({ env: { WOLFPACK_HUB_TOKEN: "env-tok" } }).get("/wt/b");
    expect(spawned[1].env.WOLFPACK_HUB_TOKEN).toBe("env-tok");
    expect(fromFile.noToken).toBe(false);
    const written = fs.readFileSync(path.join(home, ".wolfpack", "preview", "slots.json"), "utf8");
    for (const secret of ["file-tok", "env-tok"]) expect(written + JSON.stringify([fromFile, fromEnv])).not.toContain(secret);
  });

  it("reports a token file open to group or other, and still uses it", async () => {
    putToken("file-tok", 0o644);
    const loose = await mk({ env: {} }).get("/wt/a");
    expect(loose.tokenFileLoose).toBe(tokenFile());
    expect(spawned[0].env.WOLFPACK_HUB_TOKEN).toBe("file-tok");
    putToken("file-tok", 0o600);
    expect((await mk({ env: {} }).get("/wt/b")).tokenFileLoose).toBeUndefined();
  });

  it("refuses a worktree whose console already runs outside the slots, without signalling it", async () => {
    const s = mk({ servedElsewhere: () => ({ pid: 99106, port: 3230 }) });
    await expect(s.get("/wt/a")).rejects.toThrow(/already runs on :3230 \(pid 99106\); use that, or a separate worktree/);
    expect(await s.list()).toEqual([]);
    expect(killed).toEqual([]);
  });

  it("releases the slot and quotes the log when next dies instead of serving", async () => {
    const logFile = path.join(home, ".wolfpack", "preview", "slots", "3231.log");
    const s = mk({
      waitListening: async () => false,
      spawn: () => {
        fs.mkdirSync(path.dirname(logFile), { recursive: true });
        fs.writeFileSync(logFile, "   \u25b2 Next.js 16\n \u001b[31m\u2a2f\u001b[0m Another next dev server is already running.\n\n");
        alive.add(500);
        return 500;
      },
    });
    await expect(s.get("/wt/a")).rejects.toThrow(/3231.*Another next dev server is already running\./s);
    expect(await s.list()).toEqual([]);
    expect(killed).toEqual([500]);
  });

  it("a failed get does not stop the next get's slot that took over the dead runner's port", async () => {
    // A's runner dies while A waits; C's get sweeps A's record and takes 3231; then A's wait gives up.
    const a = mk({
      waitListening: async () => {
        alive.delete(500);
        await mk({ waitListening: async () => true }).get("/wt/c");
        return false;
      },
    });
    await expect(a.get("/wt/a")).rejects.toThrow(/3231.*not listening/s);
    expect(killed).toEqual([]);
    expect((await mk().list()).map((x: { port: number; worktree: string }) => `${x.port} ${x.worktree}`)).toEqual(["3231 /wt/c"]);
  });

  it("a failed get never stops another slot just because its folder name contains the port", async () => {
    const a = mk({
      waitListening: async () => {
        alive.delete(500);
        await mk({ waitListening: async () => true, portFree: async (p: number) => p !== 3231 }).get("/wt/feat-3231-x"); // lands on 3232
        return false;
      },
    });
    await expect(a.get("/wt/a")).rejects.toThrow(/not listening/);
    expect(killed).toEqual([]);
    expect((await mk().list()).map((x: { worktree: string }) => x.worktree)).toEqual(["/wt/feat-3231-x"]);
  });

  it("looks for a console served outside the slots before it takes the lock", async () => {
    const lock = path.join(home, ".wolfpack", "preview", "slots.lock");
    let lockHeld: boolean | undefined;
    await mk({ servedElsewhere: () => ((lockHeld = fs.existsSync(lock)), null) }).get("/wt/a");
    expect(lockHeld).toBe(false);
  });

  it("keeps the hub token out of the error when next's log line quotes it", async () => {
    const logFile = path.join(home, ".wolfpack", "preview", "slots", "3231.log");
    const s = mk({
      env: { WOLFPACK_HUB_TOKEN: "SECRET-TOKEN-VALUE" },
      waitListening: async () => false,
      spawn: () => {
        fs.mkdirSync(path.dirname(logFile), { recursive: true });
        fs.writeFileSync(logFile, "Error: request failed with Authorization: Bearer SECRET-TOKEN-VALUE\n");
        alive.add(500);
        return 500;
      },
    });
    const err = await s.get("/wt/a").then(
      () => "",
      (e: Error) => e.message,
    );
    expect(err).toMatch(/request failed/);
    expect(err).not.toContain("SECRET-TOKEN-VALUE");
  });

  it("keeps the hub token out of the error for a reused slot whose wait fails too", async () => {
    const logFile = path.join(home, ".wolfpack", "preview", "slots", "3231.log");
    const env = { WOLFPACK_HUB_TOKEN: "SECRET-TOKEN-VALUE-0123456789" };
    await mk({ env }).get("/wt/a"); // the slot exists; now it stops answering
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.writeFileSync(logFile, "Error: upstream rejected Bearer SECRET-TOKEN-VALUE-0123456789\n");
    const err = await mk({ env, waitListening: async () => false })
      .get("/wt/a")
      .then(
        () => "",
        (e: Error) => e.message,
      );
    expect(err).toMatch(/upstream rejected/);
    expect(err).not.toContain("SECRET-TOKEN-VALUE-0123456789");
  });

  it("does not redact a token shorter than 16 characters (it would garble the log line); real hub tokens are longer", async () => {
    const logFile = path.join(home, ".wolfpack", "preview", "slots", "3231.log");
    const s = mk({
      env: { WOLFPACK_HUB_TOKEN: "t" },
      waitListening: async () => false,
      spawn: () => {
        fs.mkdirSync(path.dirname(logFile), { recursive: true });
        fs.writeFileSync(logFile, "Error: port in use\n");
        alive.add(500);
        return 500;
      },
    });
    await expect(s.get("/wt/a")).rejects.toThrow(/Error: port in use/);
  });
});

describe("agent slots: browser tokens", () => {
  type Call = { url: string; method?: string; auth?: string };
  let calls: Call[], warnings: string[], hubStatus: number;
  const withHub = (over: Record<string, unknown> = {}) => {
    fs.mkdirSync(path.join(home, ".wolfpack", "workerd"), { recursive: true });
    fs.writeFileSync(path.join(home, ".wolfpack", "workerd", "hub.json"), JSON.stringify({ hubUrl: "http://100.64.0.9:3150" }));
    return mk({
      hubFetch: async (url: string, init: { method?: string; headers?: Record<string, string> }) => (
        calls.push({ url, method: init.method, auth: init.headers?.Authorization }),
        { status: hubStatus, json: {} }
      ),
      warn: (m: string) => warnings.push(m),
      ...over,
    });
  };
  beforeEach(() => {
    calls = [];
    warnings = [];
    hubStatus = 200;
  });

  it("release revokes the port's recorded token id with the minting token and forgets it; a second release has nothing to revoke", async () => {
    const s = withHub();
    await s.get("/wt/a");
    await s.recordToken(3231, "tok_a1");
    await s.release("3231");
    expect(calls).toEqual([{ url: "http://100.64.0.9:3150/v1/tokens/tok_a1", method: "DELETE", auth: "Bearer tok-1" }]);
    await s.get("/wt/a");
    await s.release("3231");
    expect(calls).toHaveLength(1);
  });

  it("the idle stop revokes the token of the slot it stops, and only that one", async () => {
    const s = withHub({ idleMs: 20 * 60_000 });
    await s.get("/wt/a");
    await s.get("/wt/b");
    await s.recordToken(3231, "tok_a1");
    await s.recordToken(3232, "tok_b1");
    clock += 15 * 60_000;
    await s.get("/wt/b");
    clock += 10 * 60_000;
    expect(await s.reap()).toEqual([3231]);
    expect(calls.map((c) => c.url)).toEqual(["http://100.64.0.9:3150/v1/tokens/tok_a1"]);
  });

  it("a hub that is down does not stop the release: it warns with the token id (never a token value) and still frees the slot", async () => {
    hubStatus = 0;
    const s = withHub();
    await s.get("/wt/a");
    await s.recordToken(3231, "tok_a1");
    expect(await s.release("3231")).toBe(3231);
    expect(await s.list()).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("tok_a1");
    expect(warnings[0]).not.toContain("tok-1");
  });

  it("keeps one id per port and kind: revoking one kind leaves the other; release and the idle stop revoke both", async () => {
    const s = withHub({ idleMs: 20 * 60_000 });
    await s.get("/wt/a");
    await s.get("/wt/b");
    await s.recordToken(3231, "tok_owner", "owner");
    await s.recordToken(3231, "tok_agent", "agent");
    await s.recordToken(3232, "tok_o2", "owner");
    await s.recordToken(3232, "tok_a2", "agent");
    await s.revokeToken(3231, "agent");
    expect(calls.map((c) => c.url.split("/").pop())).toEqual(["tok_agent"]);
    await s.release("3231");
    expect(calls.map((c) => c.url.split("/").pop())).toEqual(["tok_agent", "tok_owner"]);
    clock += 25 * 60_000;
    expect(await s.reap()).toEqual([3232]);
    expect(
      calls
        .map((c) => c.url.split("/").pop())
        .slice(2)
        .sort(),
    ).toEqual(["tok_a2", "tok_o2"]);
  });

  it("reads the old flat slot-tokens.json ({port: id}) as the owner's id", async () => {
    const s = withHub();
    await s.get("/wt/a");
    fs.writeFileSync(path.join(home, ".wolfpack", "preview", "slot-tokens.json"), JSON.stringify({ "3231": "tok_old" }));
    await s.revokeToken(3231, "agent");
    expect(calls).toEqual([]);
    await s.revokeToken(3231, "owner");
    expect(calls.map((c) => c.url.split("/").pop())).toEqual(["tok_old"]);
  });

  it("revokeToken revokes and clears the port's id; an already-revoked id (404) is not a warning", async () => {
    hubStatus = 404;
    const s = withHub();
    await s.get("/wt/a");
    await s.recordToken(3231, "tok_a1");
    await s.revokeToken(3231);
    await s.revokeToken(3231);
    expect(calls.map((c) => c.url)).toEqual(["http://100.64.0.9:3150/v1/tokens/tok_a1"]);
    expect(warnings).toEqual([]);
  });
});
