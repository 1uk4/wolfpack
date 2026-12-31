// wolfpack-test: no-cache
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { format } from "node:util";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createV1Client } from "@wolfpack/client";
import { runWorkerd, type RunningWorkerd } from "@wolfpack/workerd";
import { pairPack } from "./__fixtures__/pair-pack.js";

const WOLFD = fileURLToPath(new URL("./__fixtures__/scripted-wolfd.mjs", import.meta.url));
const HUBD = fileURLToPath(new URL("./__fixtures__/hubd-process.mjs", import.meta.url));

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
}, 60_000);

const eventually = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 20_000, interval: 50 });

const ended = (p: ChildProcess) => (p.exitCode !== null || p.signalCode !== null ? Promise.resolve() : new Promise((r) => p.once("exit", r)));

const files = (dir: string) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((f) => join(dir, f))
    .filter((f) => statSync(f).isFile())
    .map((f) => [f, readFileSync(f, "utf8")] as const);

async function startStack() {
  const tmp = mkdtempSync(join(tmpdir(), "send-e2e-"));
  cleanup.push(() => rmSync(tmp, { recursive: true, force: true }));
  vi.stubEnv("HOME", join(tmp, "home"));

  const printed: string[] = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const)
    vi.spyOn(console, method).mockImplementation((...args) => void printed.push(format(...args)));

  const hubDir = join(tmp, "hub");
  let hubProcess: ChildProcess;
  async function startHub(port: string) {
    const p = spawn(process.execPath, [HUBD, hubDir, port], { env: { PATH: process.env.PATH, HOME: join(tmp, "home") } });
    hubProcess = p;
    let out = "";
    for (const stream of [p.stdout!, p.stderr!])
      stream.on("data", (d) => {
        out += d;
        printed.push(String(d));
      });
    return eventually(() => {
      const url = /^hub: serving (\S+)$/m.exec(out)?.[1];
      if (!url) throw new Error(`the hub did not start: ${out}`);
      return url;
    });
  }
  cleanup.push(async () => {
    hubProcess?.kill("SIGTERM");
    if (hubProcess) await ended(hubProcess);
  });
  const url = await startHub("0");
  const pack = await pairPack(url, hubDir);

  const machineDir = join(tmp, "machine-alpha");
  const wolfDir = join(machineDir, "wolves", "alpha");
  mkdirSync(wolfDir, { recursive: true });
  writeFileSync(join(wolfDir, "wolf.yaml"), `name: alpha\nserve:\n  socket: ${join(machineDir, "unused.sock")}\n`);
  let workerd: RunningWorkerd | undefined;
  async function stopMachine() {
    await workerd?.close();
    workerd = undefined;
  }
  cleanup.push(stopMachine);

  const client = createV1Client({ baseUrl: url, token: pack.ownerToken });
  const home = () => client.threads.get({ path: { id: "alpha/home" } });
  async function startMachine() {
    workerd = await runWorkerd({
      wolvesDir: join(machineDir, "wolves"),
      port: 0,
      command: [process.execPath, WOLFD],
      env: { PATH: process.env.PATH, HOME: join(machineDir, "home"), WORK_ENDPOINT: url, WORK_TOKEN: pack.machines.alpha },
      hub: { hubUrl: url, token: pack.machines.alpha, hostId: "h-alpha" },
      configDir: join(machineDir, "config"),
      kbMirrorDir: join(machineDir, "kb-mirror"),
      kbOps: join(machineDir, "librarian"),
      outboxDir: join(machineDir, "outbox"),
      feed: false,
      usage: false,
      presenceEveryMs: 100,
      linkOptions: { baseMs: 20, capMs: 200 },
      log: (l) => void printed.push(l),
    });
    await eventually(home);
  }
  await startMachine();

  async function owner(method: string, path: string, body?: unknown) {
    const res = await fetch(`${url}${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...pack.operator },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as any;
  }
  const send = (key: string, id: string, text: string) =>
    new Promise<{ status: number; body: unknown }>((resolve, reject) => {
      const req = request(`${url}/v1/send`, { method: "POST", headers: { Authorization: `Bearer ${key}` } }, (res) => {
        let data = "";
        res.on("data", (d) => (data += d));
        res.on("end", () => resolve({ status: res.statusCode!, body: JSON.parse(data) }));
      });
      req.on("error", reject);
      req.end(JSON.stringify({ id, text }));
    });

  const supervised = () => workerd!.supervisor;
  return {
    tmp,
    machineDir,
    wolfDir,
    printed,
    owner,
    send,
    startMachine,
    stopMachine,
    createKey: async () => (await owner("POST", "/v1/send-keys", { wolf: "alpha", label: "phone" })) as { id: string; key: string },
    keys: async () => (await owner("GET", "/v1/send-keys")).items as { id: string; lastUsedAt: string | null; waiting: number }[],
    pid: () => supervised().status()[0]!.pid,
    async stopWolf() {
      writeFileSync(join(wolfDir, "down"), "");
      await supervised().restartWolf("alpha");
    },
    startWolf: () => rmSync(join(wolfDir, "down")),
    async killHub() {
      hubProcess.kill("SIGKILL");
      await ended(hubProcess);
      expect(hubProcess.signalCode).toBe("SIGKILL");
    },
    restartHub: () => startHub(new URL(url).port),
    chat: async () => (await home()).messages.filter((m) => m.role === "user").map((m) => m.text),
    async settled(texts: string[]) {
      await eventually(async () => {
        const thread = await home();
        expect(thread.messages.filter((m) => m.role === "user").map((m) => m.text)).toEqual(texts);
        expect(thread.busy).toBe(false);
        const keys = (await owner("GET", "/v1/send-keys")).items as { waiting: number }[];
        expect(keys.filter((k) => k.waiting > 0)).toEqual([]);
      });
    },
  };
}

const DONE = { status: 200, body: { accepted: true, waiting: false } };
const WAITING = { status: 200, body: { accepted: true, waiting: true } };

describe("sending into a wolf's chat with a send key", { timeout: 90_000 }, () => {
  it("puts a plain HTTP request's text in the home chat once, however often its id is sent, and records the use", async () => {
    const s = await startStack();
    const { key } = await s.createKey();
    expect((await s.keys())[0]!.lastUsedAt).toBeNull();
    expect(await s.send(key, "a", "lights off")).toEqual(DONE);
    expect((await s.keys())[0]!.lastUsedAt).toEqual(expect.any(String));
    await s.settled(["lights off"]);

    expect(await s.send(key, "a", "lights off")).toEqual(DONE);
    expect(await s.send(key, "b", "and the door")).toEqual(DONE);
    await s.settled(["lights off", "and the door"]);
  });

  it("holds a message while the machine is offline and delivers it once when it returns", async () => {
    const s = await startStack();
    const { key } = await s.createKey();
    await s.stopMachine();
    expect(await s.send(key, "a", "when you are back")).toEqual(WAITING);
    expect(await s.send(key, "a", "when you are back")).toEqual(WAITING);
    expect((await s.keys())[0]!.waiting).toBe(1);

    await s.startMachine();
    await s.settled(["when you are back"]);
    expect((await s.keys())[0]!.waiting).toBe(0);
  });

  it("holds a message while the wolf is stopped on a connected machine and delivers it once when it starts", async () => {
    const s = await startStack();
    const { key } = await s.createKey();
    await s.stopWolf();
    expect(await s.send(key, "a", "wake up")).toEqual(WAITING);
    expect((await s.keys())[0]!.waiting).toBe(1);

    s.startWolf();
    await eventually(async () => expect((await s.keys())[0]!.waiting).toBe(0));
    await s.settled(["wake up"]);
  });

  it("delivers a waiting message once after the hub is killed and restarted", async () => {
    const s = await startStack();
    const { key } = await s.createKey();
    await s.stopMachine();
    expect(await s.send(key, "a", "survive this")).toEqual(WAITING);
    await s.killHub();

    await s.restartHub();
    expect((await s.keys())[0]!.waiting).toBe(1);
    await s.startMachine();
    await s.settled(["survive this"]);
    expect(await s.send(key, "b", "after")).toEqual(DONE);
    await s.settled(["survive this", "after"]);
  });

  it("delivers a message once when wolfd is killed after taking it and before answering", async () => {
    const s = await startStack();
    const { key } = await s.createKey();
    const before = s.pid();
    writeFileSync(join(s.wolfDir, "die-on-send"), "");
    expect(await s.send(key, "a", "exactly once")).toEqual(WAITING);
    expect(existsSync(join(s.wolfDir, "die-on-send"))).toBe(false);
    await eventually(() => {
      const pid = s.pid();
      expect(pid).toEqual(expect.any(Number));
      expect(pid).not.toBe(before);
    });
    await eventually(async () => expect((await s.keys())[0]!.waiting).toBe(0));
    expect(await s.send(key, "b", "next")).toEqual(DONE);
    await s.settled(["exactly once", "next"]);
  });

  it("refuses a switched-off key and never delivers its waiting message", async () => {
    const s = await startStack();
    const off = await s.createKey();
    const on = await s.createKey();
    await s.stopMachine();
    expect(await s.send(off.key, "a", "forget this")).toEqual(WAITING);
    await s.owner("DELETE", `/v1/send-keys/${off.id}`);
    expect((await s.send(off.key, "b", "nor this")).status).toBe(401);
    expect(await s.send(on.key, "c", "keep this")).toEqual(WAITING);

    await s.startMachine();
    await s.settled(["keep this"]);
    expect((await s.send(off.key, "d", "still no")).status).toBe(401);
  });

  it("carries the largest text, in multi-byte and in escaped characters, unchanged", async () => {
    const s = await startStack();
    const { key } = await s.createKey();
    const wide = "漢é😀".repeat(8_000);
    const escaped = `x${"\u0001".repeat(31_998)}x`;
    expect([wide.length, escaped.length]).toEqual([32_000, 32_000]);
    expect(await s.send(key, "a", wide)).toEqual(DONE);
    await s.settled([wide]);
    expect(await s.send(key, "b", escaped)).toEqual(DONE);
    await s.settled([wide, escaped]);
  });

  it("prints neither the key nor the text, delivered, waiting or refused", async () => {
    const s = await startStack();
    const { key, id } = await s.createKey();
    const texts = ["secret-text-delivered", "secret-text-retried", "secret-text-waiting", "secret-text-refused"] as const;
    expect(await s.send(key, "a", texts[0])).toEqual(DONE);
    await s.settled([texts[0]]);
    writeFileSync(join(s.wolfDir, "die-on-send"), "");
    expect(await s.send(key, "b", texts[1])).toEqual(WAITING);
    await eventually(async () => expect((await s.keys())[0]!.waiting).toBe(0));
    await s.stopMachine();
    expect(await s.send(key, "c", texts[2])).toEqual(WAITING);
    await s.killHub();
    await s.restartHub();
    await s.owner("DELETE", `/v1/send-keys/${id}`);
    expect((await s.send(key, "d", texts[3])).status).toBe(401);

    const logs = files(s.machineDir).filter(([path]) => path.endsWith(".log"));
    const output = [...s.printed, ...logs.map(([, content]) => content)].join("\n");
    expect(output).toContain("hub: serving");
    expect(output).toContain("wolfd: serving");
    for (const secret of [key, ...texts]) expect(output).not.toContain(secret);
    expect(files(s.tmp).filter(([, content]) => content.includes(key))).toEqual([]);
  });
});
