import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadWolfConfig } from "@wolfpack/engine";
import { WorkerdServer } from "../router/proxy.js";
import { PackFileSchema } from "@wolfpack/protocol";
import { Supervisor, backoffDelay, defaultWolfdCommand, type SupervisorOptions } from "./supervisor.js";
import { FAKE_COMMAND, FAKE_WOLF, answering, makeWolves, until } from "../testing/helpers.js";

let sup: Supervisor | undefined;
let root = "";
afterEach(async () => {
  await sup?.stop();
  sup = undefined;
  if (root) rmSync(root, { recursive: true, force: true });
});

const crash = (url: string) => fetch(`${url}/crash`).catch(() => undefined);

describe("backoffDelay", () => {
  it("doubles from base and caps", () => {
    const b = { baseMs: 500, capMs: 30_000, healthyResetMs: 60_000 };
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((n) => backoffDelay(n, b))).toEqual([500, 1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  });
});

function stubbornWolf(root: string, onTerm: string): string[] {
  const script = join(root, "stubborn.mjs");
  writeFileSync(
    script,
    `import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync, writeSync } from "node:fs";
const root = ${JSON.stringify(root)};
const name = process.argv[process.argv.indexOf("--config") + 1].split("/").at(-2);
const report = (byte = "S") => process.env.WOLFPACK_SIGN_IN_PIPE === "3" && writeSync(3, byte);
const released = (then) => setInterval(() => existsSync(root + "/release") && then(), 20);
setInterval(() => {}, 1000);
process.on("SIGTERM", () => { ${onTerm} });
console.log("wolfd: " + name + " serving http://127.0.0.1:9");`,
  );
  return [process.execPath, script];
}

describe("Supervisor stopping a wolf that is saving a renewed sign-in", { timeout: 30_000 }, () => {
  let lines: string[] = [];
  const kills = () => lines.filter((l) => l.includes("grace expired")).length;
  const started = async (names: string[], onTerm: string, graces: { graceMs?: number; savingGraceMs?: number }) => {
    const m = makeWolves(...names);
    root = m.root;
    lines = [];
    sup = new Supervisor({ wolves: m.wolves, command: stubbornWolf(root, onTerm), ...graces, log: (l) => lines.push(l) });
    sup.start();
    await sup.whenSettled();
    return sup;
  };
  const release = () => writeFileSync(join(root, "release"), "");
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("waits past the usual grace for it to end by itself", async () => {
    const s = await started(["alpha"], "report(); released(() => process.exit(0));", { graceMs: 2000, savingGraceMs: 60_000 });
    const stopping = s.stop();
    await pause(3000);
    release();
    await stopping;
    expect(kills()).toBe(0);
  });

  it("ends one soon that hangs after it saved", async () => {
    const s = await started(["alpha"], `report(); released(() => report("D"));`, { graceMs: 2000, savingGraceMs: 60_000 });
    const stopping = s.stop();
    await pause(3000);
    expect(kills()).toBe(0);
    release();
    await stopping;
    expect(kills()).toBe(1);
  });

  it("gives a clean close of 8 s time to finish", async () => {
    const s = await started(["alpha"], "released(() => process.exit(0));", {});
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const stopping = s.stop();
      await vi.advanceTimersByTimeAsync(8000);
      expect(kills()).toBe(0);
      release();
      await stopping;
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives a wolf still saving a sign-in longer than a busy one", async () => {
    const s = await started(["alpha"], "report(); released(() => process.exit(0));", {});
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const stopping = s.stop();
      for (const until = performance.now() + 500; performance.now() < until;) await new Promise((r) => setImmediate(r));
      await vi.advanceTimersByTimeAsync(16_000);
      expect(kills()).toBe(0);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(kills()).toBe(1);
      await stopping;
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops several wolves side by side", async () => {
    const onTerm = `writeFileSync(root + "/" + name + ".term", ""); setInterval(() => existsSync(root + "/alpha.term") && existsSync(root + "/beta.term") && process.exit(0), 20);`;
    await (await started(["alpha", "beta"], onTerm, {})).stop();
    expect(kills()).toBe(0);
  });

  it("still kills one that keeps reporting and hangs", async () => {
    await (await started(["alpha"], "report(); setInterval(report, 100);", { graceMs: 300, savingGraceMs: 1500 })).stop();
    expect(kills()).toBe(1);
  });

  it.each([
    ["a logged line", `console.error("oops\\nS"); console.log("S");`],
    [
      "a process the wolf started",
      `spawnSync("sh", ["-c", 'printf S >&3; : > "$0"', root + "/ran"], { stdio: "inherit" }); if (!existsSync(root + "/ran")) process.exit(0);`,
    ],
    ["junk on the pipe", `report("junk\\n{not json\\n");`],
    [
      "an endless line on the pipe",
      `const chunk = Buffer.alloc(1 << 20, "x"); for (let left = 4 * chunk.length; left > 0; ) { try { left -= writeSync(3, chunk); } catch (e) { if (e.code !== "EAGAIN") throw e; } }`,
    ],
  ])("gives no extra time for %s", async (_, forge) => {
    const s = await started(["alpha"], `${forge} writeFileSync(root + "/forged", "");`, { graceMs: 5000, savingGraceMs: 60_000 });
    await s.stop();
    expect(existsSync(join(root, "forged"))).toBe(true);
    expect(kills()).toBe(1);
  });

  it("leaves no process when a restart races the stop", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, log: () => {} });
    sup.start();
    await sup.whenSettled();
    const restarted = expect(sup.restartWolf("alpha")).rejects.toThrow("shutting down");
    await sup.stop();
    await restarted;
    expect(sup.status().map((w) => [w.state, w.pid])).toEqual([["stopped", null]]);
  });

  it("still writes the wolves' files when a pack arrives during a stop", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    writeFileSync(join(root, "local.yaml"), "version: 1\nmachine: mac\n");
    const pack = PackFileSchema.parse({
      version: 1,
      revision: 1,
      pack: { id: "demo", name: "Demo", owner: "owner" },
      machines: { mac: {} },
      wolves: { alpha: { machine: "mac" } },
    });
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, log: () => {} });
    await sup.stop();
    expect((await sup.applyPack({ stateDir: root, pack, prev: undefined, generate: true })).written).toEqual(["alpha"]);
  });

  it("waits, when stopping, for a wolf that is being removed", async () => {
    const s = await started(["alpha"], "released(() => process.exit(0));", { graceMs: 20_000 });
    const removing = s.removeWolf("alpha");
    let stopped = false;
    const stopping = s.stop().then(() => (stopped = true));
    await pause(100);
    expect(stopped).toBe(false);
    release();
    await Promise.all([removing, stopping]);
  });
});

// Each case spawns real node children (fake wolf, orphans) and polls for sockets: under full-suite CPU load
// that startup alone can approach the 5s default, which is shorter than the helpers' own 5-8s waits.
describe("Supervisor (fake wolf)", { timeout: 20_000 }, () => {
  it("reloadConfig takes only the announced color from a re-read config; the socket and the rest stay until a real restart", () => {
    const m = makeWolves("alpha");
    root = m.root;
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, log: () => {} });
    const before = m.wolves[0];
    const fresh = { ...before, color: "blue", serve: { ...before.serve, socket: "/elsewhere.sock" }, identity: { ...before.identity, domains: ["other"] } };
    const merged = sup.reloadConfig(fresh);
    expect(merged?.color).toBe("blue");
    expect(merged?.serve).toEqual(before.serve);
    expect(merged?.identity.domains).toEqual(before.identity.domains);
    expect(sup.reloadConfig({ ...fresh, color: undefined })?.color).toBeUndefined();
    expect(sup.reloadConfig({ ...fresh, identity: { ...fresh.identity, name: "nope" } })).toBeUndefined();
  });

  it("boots each wolf, exposes urls, logs to <den>/logs/wolfd.log, stops cleanly", async () => {
    const m = makeWolves("alpha", "beta");
    root = m.root;
    const lines: string[] = [];
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, log: (l) => lines.push(l) });
    sup.start();
    await sup.whenSettled();
    expect(sup.status().map((s) => [s.name, s.state])).toEqual([
      ["alpha", "online"],
      ["beta", "online"],
    ]);
    const url = sup.upstream("alpha")!;
    expect((await (await fetch(`${url}/v1/wolves`)).json()).wolves[0].name).toBe("alpha");
    expect(lines.some((l) => l.startsWith("[alpha] ") && l.includes("serving http://"))).toBe(true);
    const logFile = sup.status()[0].logFile;
    expect(logFile.endsWith("/den/logs/wolfd.log")).toBe(true);
    expect(readFileSync(logFile, "utf8")).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z .*serving http/m);
    await sup.stop();
    expect(sup.status().every((s) => s.state === "stopped")).toBe(true);
    expect(sup.upstream("alpha")).toBeUndefined();
  });

  it("timestamps every wolf line on the default stderr log, which is stack.log (work-wolfpack-F3glHLg)", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    const written: string[] = [];
    const spy = vi.spyOn(process.stderr, "write").mockImplementation(((c: string | Uint8Array) => (written.push(String(c)), true)) as never);
    try {
      sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND });
      sup.start();
      await sup.whenSettled();
    } finally {
      spy.mockRestore();
    }
    expect(written.find((l) => l.includes("[alpha] ") && l.includes("serving http://"))).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z \[alpha\] /);
  });

  it("restarts a crashed child with backoff and counts restarts", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, backoff: { baseMs: 100, capMs: 400, healthyResetMs: 60_000 }, log: () => {} });
    sup.start();
    await sup.whenSettled();
    const firstUrl = sup.upstream("alpha")!;
    await crash(firstUrl);
    await until(() => sup!.status()[0].state === "restarting", 5000, "restarting");
    expect(sup.upstream("alpha")).toBeUndefined();
    await until(() => sup!.status()[0].state === "online", 5000, "back online");
    expect(sup.status()[0].restarts).toBe(1);
    expect(sup.upstream("alpha")).not.toBe(firstUrl);
    // second consecutive crash waits longer (failures=2 → 200ms)
    await crash(sup.upstream("alpha")!);
    await until(() => sup!.status()[0].state === "restarting", 5000, "restarting 2");
    expect(sup.status()[0].failures).toBe(2);
    expect(sup.status()[0].nextRestartInMs).toBeGreaterThan(100);
    await until(() => sup!.status()[0].state === "online", 5000, "online 2");
    expect(sup.status()[0].restarts).toBe(2);
  });

  it("marks a wolf failed after maxRestarts consecutive crashes", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    sup = new Supervisor({
      wolves: m.wolves,
      command: FAKE_COMMAND,
      env: { ...process.env, FAKE_EXIT_IMMEDIATELY: "1" },
      backoff: { baseMs: 10, capMs: 20, healthyResetMs: 60_000 },
      maxRestarts: 3,
      log: () => {},
    });
    sup.start();
    await until(() => sup!.status()[0].state === "failed", 5000, "failed");
    expect(sup.status()[0].restarts).toBe(3);
    expect(readFileSync(sup.status()[0].logFile, "utf8")).toContain("marked failed");
  });

  it("retries, then marks failed, a wolf whose launch throws", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    sup = new Supervisor({ wolves: m.wolves, command: ["wolfd\0"], transport: "socket", backoff: { baseMs: 10, capMs: 20 }, maxRestarts: 1, log: () => {} });
    sup.start();
    await until(() => sup!.status()[0].state === "failed", 5000, "failed");
    expect(sup.status()[0].restarts).toBe(1);
  });

  it("SIGKILLs a child that ignores SIGTERM after the grace period", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    sup = new Supervisor({
      wolves: m.wolves,
      command: [process.execPath, "-e", "process.on('SIGTERM',()=>{});console.log('wolfd: alpha serving http://127.0.0.1:1');setInterval(()=>{},1000)", "--"],
      graceMs: 200,
      log: () => {},
    });
    sup.start();
    await sup.whenSettled();
    const t = Date.now();
    await sup.stop();
    expect(Date.now() - t).toBeGreaterThanOrEqual(150);
    expect(sup.status()[0].state).toBe("stopped");
  });
});

// Each case spawns real node children (fake wolf, orphans) and polls for sockets: under full-suite CPU load
// that startup alone can approach the 5s default, which is shorter than the helpers' own 5-8s waits.
describe("Supervisor (socket transport, fake wolf)", { timeout: 20_000 }, () => {
  let orphan: ChildProcess | undefined;
  let proxy: WorkerdServer | undefined;
  afterEach(async () => {
    orphan?.kill("SIGKILL");
    orphan = undefined;
    await proxy?.close();
    proxy = undefined;
  });
  const sockOf = (m: { wolves: { serve: { socket: string } }[] }) => m.wolves[0].serve.socket;

  it("spawns with --socket <serve.socket>, reports unix: url, proxies over the socket", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, transport: "socket", log: () => {} });
    sup.start();
    await sup.whenSettled();
    expect(sup.upstream("alpha")).toBe(`unix:${sockOf(m)}`);
    expect(sup.status()[0].adopted).toBe(false);
    proxy = new WorkerdServer({ registry: sup });
    const base = await proxy.listen();
    const d = await (await fetch(`${base}/v1/threads/${encodeURIComponent("alpha/home")}`)).json();
    expect(d.served_by).toBe("alpha");
    const list = await (await fetch(`${base}/v1/wolves`)).json();
    expect(list.wolves[0]).toMatchObject({ name: "alpha", status: "online", host: "fake" });
    const sse = await fetch(`${base}/v1/threads/${encodeURIComponent("alpha/home")}/stream`);
    expect(await sse.text()).toContain("[DONE]");
  });

  it("adopts a live orphan on the socket: no second spawn, proxy works, healthz shows adopted", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    const sock = sockOf(m);
    orphan = spawn(process.execPath, [FAKE_WOLF, "--config", m.wolves[0].file, "--socket", sock], { stdio: "ignore" });
    await answering(sock, 5000, "orphan socket");
    const marker = join(root, "spawned");
    const lines: string[] = [];
    sup = new Supervisor({
      wolves: m.wolves,
      // would drop a marker file if the supervisor spawned anything
      command: [process.execPath, "-e", `require('fs').writeFileSync(${JSON.stringify(marker)},'x')`, "--"],
      transport: "socket",
      log: (l) => lines.push(l),
    });
    sup.start();
    await sup.whenSettled();
    expect(sup.status()[0]).toMatchObject({ state: "online", adopted: true, pid: null });
    expect(lines.some((l) => l.includes("adopted orphan"))).toBe(true);
    proxy = new WorkerdServer({ registry: sup, health: () => ({ ok: true, wolves: sup!.status() }) });
    const base = await proxy.listen();
    expect((await (await fetch(`${base}/v1/threads/${encodeURIComponent("alpha/home")}`)).json()).served_by).toBe("alpha");
    expect((await (await fetch(`${base}/healthz`)).json()).wolves[0]).toMatchObject({ state: "online", adopted: true });
    await sup.stop();
    expect(existsSync(marker)).toBe(false);
    // adopted wolves are not ours to kill
    expect(orphan.exitCode).toBeNull();
    expect(existsSync(sock)).toBe(true);
  });

  it("adopts a live orphan that answers after more than 1 s: its socket stays and no second wolfd starts", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    const sock = sockOf(m);
    orphan = spawn(process.execPath, [FAKE_WOLF, "--config", m.wolves[0].file, "--socket", sock], {
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, FAKE_ANSWER_DELAY_MS: "1500" },
    });
    await new Promise((r) => orphan!.stdout!.once("data", r));
    const inode = statSync(sock).ino;
    const lines: string[] = [];
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, transport: "socket", log: (l) => lines.push(l) });
    sup.start();
    await sup.whenSettled();
    expect(lines.filter((l) => /spawned pid|removed stale socket/.test(l))).toEqual([]);
    expect(sup.status()[0]).toMatchObject({ state: "online", adopted: true, pid: null });
    expect(orphan.exitCode).toBeNull();
  });

  it("does not restart an adopted wolfd that is slow to answer once", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    const sock = sockOf(m);
    orphan = spawn(process.execPath, [FAKE_WOLF, "--config", m.wolves[0].file, "--socket", sock], { stdio: "ignore" });
    await answering(sock, 5000, "orphan socket");
    const lines: string[] = [];
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, transport: "socket", log: (l) => lines.push(l) });
    sup.start();
    await sup.whenSettled();
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    orphan.kill("SIGSTOP");
    await pause(2500);
    orphan.kill("SIGCONT");
    await pause(1500);
    expect(lines.filter((l) => /restart #|spawned pid/.test(l))).toEqual([]);
    expect(sup.status()[0]).toMatchObject({ state: "online", adopted: true });
  });

  it("keeps an orphan that never answers offline, says so, keeps its socket and starts no second wolfd", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    const sock = sockOf(m);
    orphan = spawn(process.execPath, [FAKE_WOLF, "--config", m.wolves[0].file, "--socket", sock], { stdio: "ignore" });
    await answering(sock, 5000, "orphan socket");
    orphan.kill("SIGSTOP");
    const inode = statSync(sock).ino;
    const lines: string[] = [];
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, transport: "socket", log: (l) => lines.push(l) });
    sup.start();
    await new Promise((r) => setTimeout(r, 3500));
    expect(lines.filter((l) => /restart #|spawned pid|removed stale socket/.test(l))).toEqual([]);
    expect(statSync(sock).ino).toBe(inode);
    expect(sup.status()[0]).toMatchObject({ adopted: true, pid: null });
    expect(sup.status()[0].state).not.toBe("online");
    expect(sup.upstream("alpha")).toBeUndefined();
    const told = lines.filter((l) => l.includes("does not answer (timeout)"));
    expect(told).toHaveLength(1);
    expect(told[0]).toContain(`a process holds the socket ${sock} of wolf alpha`);
    expect(told[0]).toContain("left running so that two never write the same session");
    expect(told[0]).toContain("The wolf is offline, and updates on this machine are held back until it answers or is stopped");
  });

  it("restarts a silent adopted orphan once it dies", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    const sock = sockOf(m);
    orphan = spawn(process.execPath, [FAKE_WOLF, "--config", m.wolves[0].file, "--socket", sock], { stdio: "ignore" });
    await answering(sock, 5000, "orphan socket");
    orphan.kill("SIGSTOP");
    sup = new Supervisor({
      wolves: m.wolves,
      command: FAKE_COMMAND,
      transport: "socket",
      backoff: { baseMs: 50, capMs: 100, healthyResetMs: 60_000 },
      log: () => {},
    });
    sup.start();
    await until(() => sup!.status()[0].adopted, 5000, "adopted");
    expect(sup.status()[0].state).not.toBe("online");
    orphan.kill("SIGKILL");
    await until(() => sup!.status()[0].adopted === false && sup!.status()[0].state === "online", 8000, "respawned");
    expect(sup.status()[0].pid).not.toBeNull();
  });

  it("restarts via spawn when an adopted orphan dies", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    const sock = sockOf(m);
    orphan = spawn(process.execPath, [FAKE_WOLF, "--config", m.wolves[0].file, "--socket", sock], { stdio: "ignore" });
    await answering(sock, 5000, "orphan socket");
    sup = new Supervisor({
      wolves: m.wolves,
      command: FAKE_COMMAND,
      transport: "socket",
      backoff: { baseMs: 50, capMs: 100, healthyResetMs: 60_000 },
      log: () => {},
    });
    sup.start();
    await sup.whenSettled();
    expect(sup.status()[0].adopted).toBe(true);
    orphan.kill("SIGKILL"); // leaves a stale socket file behind
    await until(() => sup!.status()[0].adopted === false && sup!.status()[0].state === "online", 8000, "respawned");
    expect(sup.status()[0].pid).not.toBeNull();
  });

  const deadSocket = (sock: string) =>
    spawnSync(process.execPath, ["-e", "require('net').createServer().listen(process.argv[1], () => process.kill(process.pid, 'SIGKILL'))", sock]);
  type Done = Parameters<NonNullable<SupervisorOptions["socketHost"]>["run"]>[3];
  const mac = (...result: Parameters<Done>) => ({ platform: "darwin" as const, run: vi.fn((_file, _args, _options, done: Done) => done(...result)) });
  const nothing = () => mac({ code: 1 }, "", "");

  async function startOnDeadSocket(socketHost: SupervisorOptions["socketHost"]) {
    const m = makeWolves("alpha");
    root = m.root;
    const sock = sockOf(m);
    deadSocket(sock);
    const lines: string[] = [];
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, transport: "socket", socketHost, log: (l) => lines.push(l) });
    sup.start();
    await until(() => sup!.status()[0].adopted || sup!.status()[0].state === "online", 8000, "adopted or spawned");
    return { sock, lines };
  }

  it("on macOS keeps a refusing socket that lsof gives a pid for, starts nothing and names the pid", async () => {
    const host = mac(null, "4242\n", "");
    const { sock, lines } = await startOnDeadSocket(host);
    expect(host.run.mock.calls[0].slice(0, 2)).toEqual(["/usr/sbin/lsof", ["-w", "-t", sock]]);
    expect(lines.filter((l) => /spawned pid|removed stale socket/.test(l))).toEqual([]);
    expect(existsSync(sock)).toBe(true);
    expect(sup!.status()[0]).toMatchObject({ adopted: true, pid: null });
    expect(sup!.status()[0].state).not.toBe("online");
    expect(lines.join("\n")).toContain("does not answer (ECONNREFUSED)");
    expect(lines.join("\n")).toContain("run `kill 4242`");
    expect(lines.join("\n")).not.toContain("held back");
  });

  it.each([
    ["times out", mac({ code: null }, "", "")],
    ["is missing", mac({ code: "ENOENT" }, "", "")],
    ["exits with another code", mac({ code: 2 }, "", "")],
    ["exits 1 with a warning on stderr", mac({ code: 1 }, "", "lsof: WARNING: can't stat\n")],
    ["exits 1 with text on stdout", mac({ code: 1 }, "4242\n", "")],
  ])("on macOS keeps a refusing socket when lsof %s, without claiming a process", async (_name, host) => {
    const { sock, lines } = await startOnDeadSocket(host);
    expect(lines.filter((l) => /spawned pid|removed stale socket/.test(l))).toEqual([]);
    expect(existsSync(sock)).toBe(true);
    expect(lines.join("\n")).toContain("unknown whether a process holds it");
  });

  it("escapes a quote in the socket path of the command to paste", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    const sock = join(root, "o'w.sock");
    m.wolves[0].serve.socket = sock;
    deadSocket(sock);
    const lines: string[] = [];
    const socketHost = mac({ code: 2 }, "", "");
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, transport: "socket", socketHost, log: (l) => lines.push(l) });
    sup.start();
    await until(() => sup!.status()[0].adopted, 8000, "adopted");
    expect(lines.join("\n")).toContain(`/usr/sbin/lsof -w -t '${root}/o'\\''w.sock'`);
  });

  it("gives lsof and --socket the configured path through a symlinked folder, unresolved", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    mkdirSync(join(root, "real"));
    symlinkSync(join(root, "real"), join(root, "link"));
    const sock = join(root, "link", "w.sock");
    writeFileSync(m.wolves[0].file, `name: alpha\nserve:\n  socket: ${sock}\n`);
    deadSocket(sock);
    const argv = join(root, "argv.json");
    const record = `require("fs").writeFileSync(${JSON.stringify(argv)}, JSON.stringify(process.argv))`;
    const socketHost = nothing();
    const wolves = [loadWolfConfig(m.wolves[0].file).config];
    sup = new Supervisor({ wolves, command: [process.execPath, "-e", record, "--"], transport: "socket", socketHost, log: () => {} });
    sup.start();
    await until(() => existsSync(argv) && readFileSync(argv, "utf8").endsWith("]"), 8000, "spawned");
    expect(socketHost.run.mock.calls[0][1]).toEqual(["-w", "-t", sock]);
    const spawned: string[] = JSON.parse(readFileSync(argv, "utf8"));
    expect(spawned[spawned.indexOf("--socket") + 1]).toBe(sock);
  });

  it("logs each hang of an adopted wolfd once, with the status it answered", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    const sock = sockOf(m);
    const server = `let status = 200;
      process.on("SIGUSR2", () => (status = status === 200 ? 503 : 200));
      require("http").createServer((q, r) => r.writeHead(status).end("{}")).listen(process.argv[1]);`;
    orphan = spawn(process.execPath, ["-e", server, sock], { stdio: "ignore" });
    await answering(sock, 5000, "orphan socket");
    const lines: string[] = [];
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, transport: "socket", log: (l) => lines.push(l) });
    sup.start();
    await sup.whenSettled();
    const hangs = () => lines.filter((l) => l.includes("a process holds the socket"));
    const polls = () => new Promise((r) => setTimeout(r, 2500));

    orphan.kill("SIGUSR2");
    await until(() => hangs().length === 1, 5000, "first hang");
    await polls();
    expect(hangs()).toHaveLength(1);
    expect(hangs()[0]).toContain("but answered with status 503, not 200");
    expect(hangs()[0]).not.toContain("does not answer");

    orphan.kill("SIGUSR2");
    await until(() => lines.some((l) => l.includes("adopted wolfd answers")), 5000, "recovery");
    orphan.kill("SIGUSR2");
    await polls();
    expect(hangs()).toHaveLength(2);
  });

  it("on macOS removes a stale socket and spawns when lsof finds nothing", async () => {
    const { lines } = await startOnDeadSocket(nothing());
    expect(lines.some((l) => l.includes("removed stale socket"))).toBe(true);
    expect(sup!.status()[0]).toMatchObject({ state: "online", adopted: false });
  });

  it("never asks lsof on Linux", async () => {
    const host = { ...mac(null, "4242\n", ""), platform: "linux" as const };
    await startOnDeadSocket(host);
    expect(host.run).not.toHaveBeenCalled();
    expect(sup!.status()[0]).toMatchObject({ state: "online", adopted: false });
  });

  it("on macOS restarts an adopted wolfd that dies when lsof finds nothing", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    const sock = sockOf(m);
    orphan = spawn(process.execPath, [FAKE_WOLF, "--config", m.wolves[0].file, "--socket", sock], { stdio: "ignore" });
    await answering(sock, 5000, "orphan socket");
    const host = nothing();
    const backoff = { baseMs: 50, capMs: 100, healthyResetMs: 60_000 };
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, transport: "socket", backoff, socketHost: host, log: () => {} });
    sup.start();
    await sup.whenSettled();
    orphan.kill("SIGKILL");
    await until(() => sup!.status()[0].adopted === false && sup!.status()[0].state === "online", 8000, "respawned");
    expect(host.run).toHaveBeenCalled();
  });

  it("removes a stale socket file (nothing answering) and spawns", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    writeFileSync(sockOf(m), "");
    const lines: string[] = [];
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, transport: "socket", log: (l) => lines.push(l) });
    sup.start();
    await sup.whenSettled();
    expect(sup.status()[0]).toMatchObject({ state: "online", adopted: false });
    expect(lines.some((l) => l.includes("removed stale socket"))).toBe(true);
  });
});

describe("Supervisor (real wolfd bin)", () => {
  const bin = new URL("../../../wolfd/dist/bin/wolfd.js", import.meta.url).pathname;
  it.skipIf(!existsSync(bin))("default command resolves the harness bin without PATH", () => {
    const [node, entry] = defaultWolfdCommand();
    expect(node).toBe(process.execPath);
    expect(existsSync(entry)).toBe(true);
    expect(entry.endsWith("/dist/bin/wolfd.js")).toBe(true);
  });

  it.skipIf(!existsSync(bin))(
    "default spawn (stripped PATH, socket) boots, serves through the proxy, shuts down (no turns, no API key)",
    async () => {
      const m = makeWolves("realwolf");
      root = m.root;
      const { mkdirSync } = await import("node:fs");
      mkdirSync(join(root, "realwolf", "work"));
      writeFileSync(
        join(root, "realwolf", "wolf.yaml"),
        `name: realwolf\ncwd: ${join(root, "realwolf", "work")}\nserve:\n  socket: ${join(root, "realwolf.sock")}\n`,
      );
      const tier = { model: "claude-haiku-5-5", modelSource: "default", provider: "anthropic", piModel: "anthropic/claude-haiku-5-5" };
      writeFileSync(
        join(root, "models.json"),
        JSON.stringify({
          location: "local",
          transport: "api",
          transportSource: "default",
          tiers: { main: tier, smart: tier, fast: tier },
          steps: {},
          warnings: [],
        }),
      );
      const { discoverWolves } = await import("@wolfpack/engine");
      sup = new Supervisor({
        wolves: discoverWolves(root).wolves.map((l) => l.config),
        env: { WOLFPACK_MODELS_FILE: join(root, "models.json"), HOME: root, PATH: "/nonexistent" },
        log: () => {},
      });
      sup.start();
      await sup.whenSettled(20_000);
      expect(sup.status()[0].state).toBe("online");
      expect(sup.upstream("realwolf")).toBe(`unix:${join(root, "realwolf.sock")}`);
      const server = new WorkerdServer({ registry: sup });
      const base = await server.listen();
      try {
        const body = await (await fetch(`${base}/v1/wolves`)).json();
        expect(body.wolves[0]).toMatchObject({ name: "realwolf", status: "online" });
        const created = await fetch(`${base}/v1/threads?wolf=realwolf`, { method: "POST", body: '{"kind":"home"}' });
        expect((await created.json()).id).toBe("realwolf/home");
      } finally {
        await server.close();
      }
      await sup.stop();
      expect(sup.status()[0].state).toBe("stopped");
      expect(existsSync(join(root, "realwolf.sock"))).toBe(false);
    },
    40_000,
  );
});

describe("Supervisor (stale socket in a directory workerd cannot write)", { timeout: 20_000 }, () => {
  it.skipIf(process.getuid?.() === 0)("keeps going (no crash) and still spawns when the stale socket cannot be removed", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    const sock = m.wolves[0].serve.socket;
    writeFileSync(sock, ""); // stale: nothing answers
    chmodSync(root, 0o555); // dir not writable: unlink fails with EACCES
    const lines: string[] = [];
    try {
      sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, transport: "socket", log: (l) => lines.push(l) });
      sup.start();
      await until(() => lines.some((l) => l.includes("stale socket") && l.includes("left in place")), 5000, "stale socket logged");
    } finally {
      chmodSync(root, 0o755);
    }
  });
});

/** A fake systemctl: `show` answers the next queued InvocationID (the last one repeats); every call is recorded. Never runs the real thing. */
function fakeSystemctl(invocations: string[]) {
  const calls: string[][] = [];
  let shown = 0;
  return {
    calls,
    run: async (args: string[]) => {
      calls.push(args);
      if (args[0] === "show") return `${invocations[Math.min(shown++, invocations.length - 1)]}\n`;
      return "";
    },
  };
}

describe("Supervisor.restartWolf", { timeout: 20_000 }, () => {
  let orphan: ChildProcess | undefined;
  afterEach(() => {
    orphan?.kill("SIGKILL");
    orphan = undefined;
  });

  it("restarts a unit-wrapped wolf through its systemd unit and reports the new InvocationID", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    const sc = fakeSystemctl(["inv-1", "inv-2"]);
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, wolfdUnits: true, systemctl: sc.run, log: () => {} });
    sup.start();
    await sup.whenSettled();
    expect(await sup.restartWolf("alpha")).toEqual({ invocation: "inv-2" });
    expect(sc.calls).toContainEqual(["restart", "wolfd@alpha.service"]);
    await sup.whenSettled();
    expect(sup.status()[0].state).toBe("online");
  });

  it("fails with 'the wolf did not restart' when the unit's InvocationID is unchanged", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, wolfdUnits: true, systemctl: fakeSystemctl(["same"]).run, log: () => {} });
    sup.start();
    await sup.whenSettled();
    await expect(sup.restartWolf("alpha")).rejects.toThrow("the wolf did not restart");
    await sup.whenSettled(); // the wrapper is back, supervision continues
    expect(sup.status()[0].state).toBe("online");
  });

  it("reports an unconfirmed restart, not a failure, when the second InvocationID read fails after a successful restart", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    const calls: string[][] = [];
    let shows = 0;
    const run = async (args: string[]) => {
      calls.push(args);
      if (args[0] === "show" && ++shows === 2) throw new Error("systemctl show failed");
      return args[0] === "show" ? "inv-1\n" : "";
    };
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, wolfdUnits: true, systemctl: run, log: () => {} });
    sup.start();
    await sup.whenSettled();
    expect(await sup.restartWolf("alpha")).toEqual({ unconfirmed: true });
    expect(calls).toContainEqual(["restart", "wolfd@alpha.service"]);
    await sup.whenSettled();
    expect(sup.status()[0].state).toBe("online");
  });

  it("a failing first InvocationID read throws before any restart is issued", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    const calls: string[][] = [];
    const run = async (args: string[]) => {
      calls.push(args);
      throw new Error("systemctl show failed");
    };
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, wolfdUnits: true, systemctl: run, log: () => {} });
    sup.start();
    await sup.whenSettled();
    await expect(sup.restartWolf("alpha")).rejects.toThrow("systemctl show failed");
    expect(calls.some((c) => c[0] === "restart")).toBe(false);
  });

  it("restarts an adopted wolfd through its unit instead of refusing", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    const sock = m.wolves[0].serve.socket;
    orphan = spawn(process.execPath, [FAKE_WOLF, "--config", m.wolves[0].file, "--socket", sock], { stdio: "ignore" });
    await answering(sock, 5000, "orphan socket");
    const sc = fakeSystemctl(["inv-1", "inv-2"]);
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, transport: "socket", wolfdUnits: true, systemctl: sc.run, log: () => {} });
    sup.start();
    await sup.whenSettled();
    expect(sup.status()[0].adopted).toBe(true);
    expect(await sup.restartWolf("alpha")).toEqual({ invocation: "inv-2" });
    expect(sc.calls).toContainEqual(["restart", "wolfd@alpha.service"]);
  });

  it("a plain child is stopped and respawned as before: new pid, systemctl never called", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    const sc = fakeSystemctl(["x"]);
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, systemctl: sc.run, log: () => {} });
    sup.start();
    await sup.whenSettled();
    const pid = sup.status()[0].pid;
    await sup.restartWolf("alpha");
    await until(() => sup!.status()[0].state === "online", 8000, "back online");
    expect(sup.status()[0].pid).not.toBe(pid);
    expect(sc.calls).toEqual([]);
  });

  it.each(["socket", "tcp"] as const)("starts a plain child once per restart (%s), so it can be restarted again", async (transport) => {
    const m = makeWolves("alpha");
    root = m.root;
    const lines: string[] = [];
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, transport, backoff: { baseMs: 100 }, log: (l) => lines.push(l) });
    sup.start();
    await sup.whenSettled();
    for (const spawned of [2, 3]) {
      await sup.restartWolf("alpha");
      await until(() => sup!.status()[0].state === "online", 8000, "back online");
      await new Promise((r) => setTimeout(r, 500));
      expect(lines.filter((l) => l.includes("spawned pid"))).toHaveLength(spawned);
      expect(sup.status()[0]).toMatchObject({ state: "online", adopted: false, restarts: 0, nextRestartInMs: null });
    }
  });

  it.each(["socket", "tcp"] as const)("two overlapping restarts start one wolfd, and a request after the start restarts again (%s)", async (transport) => {
    const m = makeWolves("alpha");
    root = m.root;
    const lines: string[] = [];
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, transport, log: (l) => lines.push(l) });
    sup.start();
    await sup.whenSettled();
    const settled = async () => {
      await until(() => sup!.status()[0].state === "online", 8000, "back online");
      await new Promise((r) => setTimeout(r, 500));
      return lines.filter((l) => l.includes("spawned pid")).length;
    };
    await Promise.all([sup.restartWolf("alpha"), sup.restartWolf("alpha")]);
    expect(await settled()).toBe(2);
    const alive = () => lines.filter((l) => l.includes("spawned pid")).length - lines.filter((l) => l.includes("exited")).length;
    await sup.restartWolf("alpha");
    await sup.restartWolf("alpha");
    const before = await settled();
    expect(alive()).toBe(1);
    await sup.restartWolf("alpha");
    expect(await settled()).toBe(before + 1);
    expect(alive()).toBe(1);
  });

  it("restarts the unit again for a request made while systemd is restarting it", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    const lines: string[] = [];
    let restarts = 0;
    let open = () => {};
    const gate = new Promise<void>((r) => (open = r));
    const run = async (args: string[]) => {
      if (args[0] === "restart" && ++restarts === 1) await gate;
      return args[0] === "show" ? `inv-${restarts}\n` : "";
    };
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, wolfdUnits: true, systemctl: run, log: (l) => lines.push(l) });
    sup.start();
    await sup.whenSettled();
    const first = sup.restartWolf("alpha");
    await until(() => restarts === 1, 5000, "systemctl restart");
    const later = sup.restartWolf("alpha");
    await new Promise((r) => setTimeout(r, 200));
    open();
    expect(await Promise.all([first, later])).toEqual([{ invocation: "inv-1" }, { invocation: "inv-2" }]);
    await sup.whenSettled();
    await new Promise((r) => setTimeout(r, 500));
    expect(lines.filter((l) => l.includes("spawned pid")).length - lines.filter((l) => l.includes("exited")).length).toBe(1);
  });

  it("takes the place of a crash restart that is already waiting", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    const lines: string[] = [];
    sup = new Supervisor({ wolves: m.wolves, command: FAKE_COMMAND, backoff: { baseMs: 1500 }, log: (l) => lines.push(l) });
    sup.start();
    await sup.whenSettled();
    await crash(sup.upstream("alpha")!);
    await until(() => sup!.status()[0].state === "restarting", 8000, "crash restart waiting");
    await sup.restartWolf("alpha");
    await until(() => sup!.status()[0].state === "online", 8000, "back online");
    await new Promise((r) => setTimeout(r, 2000));
    expect(lines.filter((l) => l.includes("spawned pid"))).toHaveLength(2);
    expect(sup.status()[0]).toMatchObject({ state: "online", adopted: false });
  });

  it("starts once more after a close that needs most of the stop grace", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    const lines: string[] = [];
    const command = stubbornWolf(root, "setTimeout(() => process.exit(0), 3000);");
    sup = new Supervisor({ wolves: m.wolves, command, graceMs: 4000, backoff: { baseMs: 100 }, log: (l) => lines.push(l) });
    sup.start();
    await sup.whenSettled();
    await sup.restartWolf("alpha");
    await until(() => sup!.status()[0].state === "online", 8000, "back online");
    await new Promise((r) => setTimeout(r, 500));
    expect(lines.filter((l) => l.includes("grace expired"))).toHaveLength(0);
    expect(lines.filter((l) => l.includes("spawned pid"))).toHaveLength(2);
    expect(sup.status()[0]).toMatchObject({ state: "online", restarts: 0, nextRestartInMs: null });
  });
});

describe("Supervisor (Pack key file)", { timeout: 20_000 }, () => {
  it("spawns each wolfd with the key file merged over the inherited env, read fresh on every restart", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    writeFileSync(join(root, "alpha", "models.json"), '{"transport": "api"}');
    const keyFile = join(root, "keys.env");
    const dump = join(root, "seen.txt");
    writeFileSync(keyFile, "ANTHROPIC_API_KEY=pack-one\nDEEPGRAM_API_KEY=dg-one\n");
    sup = new Supervisor({
      wolves: m.wolves,
      command: FAKE_COMMAND,
      keyFile,
      env: { ...process.env, ANTHROPIC_API_KEY: "inherited", FAKE_DUMP_ENV_FILE: dump, FAKE_DUMP_ENV_NAME: "ANTHROPIC_API_KEY" },
      log: () => {},
    });
    sup.start();
    await sup.whenSettled();
    expect(readFileSync(dump, "utf8")).toBe("pack-one");
    writeFileSync(keyFile, "ANTHROPIC_API_KEY=pack-two\n");
    await sup.restartWolf("alpha");
    await until(() => readFileSync(dump, "utf8") === "pack-two", 8000, "new key in the respawned child");
  });

  it("names each wolf's activity lane in its env only when an activity lane root is given", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    const dumpOf = (n: string) => join(root, `lane-${n}.txt`);
    const run = async (activityLaneRoot: string | undefined) => {
      const s = new Supervisor({
        wolves: m.wolves,
        command: FAKE_COMMAND,
        ...(activityLaneRoot ? { activityLaneRoot } : {}),
        env: {
          ...process.env,
          WOLFPACK_ACTIVITY_LANE: undefined,
          FAKE_DUMP_ENV_FILE: dumpOf(activityLaneRoot ? "on" : "off"),
          FAKE_DUMP_ENV_NAME: "WOLFPACK_ACTIVITY_LANE",
        },
        log: () => {},
      });
      s.start();
      await s.whenSettled();
      await s.stop();
    };
    await run(undefined);
    expect(readFileSync(dumpOf("off"), "utf8")).toBe("<unset>");
    await run(join(root, "ops", "activity"));
    // one wolf: the fake writes the shared dump file, so two wolves would race on it; the lane is <root>/<wolf>
    expect(readFileSync(dumpOf("on"), "utf8")).toMatch(/ops[\\/]activity[\\/]alpha$/);
  });

  it("withholds the Pack's Anthropic key only from a wolf whose every tier is on an ownCredentials plug-in; built-in tiers get it whatever transport is stored", async () => {
    const m = makeWolves("plug", "unknown", "legacy");
    root = m.root;
    const plugins = join(root, "plugins");
    mkdirSync(join(plugins, "acme"), { recursive: true });
    writeFileSync(join(plugins, "acme", "package.json"), JSON.stringify({ wolfpack: { apiVersion: 1, providers: ["acme-llm"], ownCredentials: true } }));
    const tiers = (p: string) => ({ main: { piProvider: p }, smart: { piProvider: p }, fast: { piProvider: p } });
    writeFileSync(join(root, "plug", "models.json"), JSON.stringify({ transport: "plugin", tiers: tiers("acme-llm") }));
    writeFileSync(join(root, "legacy", "models.json"), JSON.stringify({ transport: "subscription", tiers: tiers("anthropic") }));
    writeFileSync(join(root, "unknown", "models.json"), JSON.stringify({ tiers: tiers("anthropic") }));
    for (const w of m.wolves) if (w.identity.name === "plug") (w as { plugins?: string[] }).plugins = ["acme"];
    const keyFile = join(root, "keys.env");
    writeFileSync(keyFile, "ANTHROPIC_API_KEY=pack-one\n");
    const seen: Record<string, string> = {};
    for (const w of m.wolves) {
      const dump = join(root, `${w.identity.name}.txt`);
      const s2 = new Supervisor({
        wolves: [w],
        command: FAKE_COMMAND,
        keyFile,
        env: { ...process.env, ANTHROPIC_API_KEY: "", WOLFPACK_PLUGINS_DIR: plugins, FAKE_DUMP_ENV_FILE: dump, FAKE_DUMP_ENV_NAME: "ANTHROPIC_API_KEY" },
        log: () => {},
      });
      s2.start();
      await s2.whenSettled();
      seen[w.identity.name] = readFileSync(dump, "utf8");
      await s2.stop();
    }
    expect(seen).toEqual({ plug: "", unknown: "pack-one", legacy: "pack-one" });
  });

  it("falls back to the inherited env when the key file is missing or lacks the key", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    const dump = join(root, "seen.txt");
    sup = new Supervisor({
      wolves: m.wolves,
      command: FAKE_COMMAND,
      keyFile: join(root, "absent.env"),
      env: { ...process.env, ANTHROPIC_API_KEY: "inherited", FAKE_DUMP_ENV_FILE: dump, FAKE_DUMP_ENV_NAME: "ANTHROPIC_API_KEY" },
      log: () => {},
    });
    sup.start();
    await sup.whenSettled();
    expect(readFileSync(dump, "utf8")).toBe("inherited");
  });
});

describe("Supervisor.wolfRunning", { timeout: 30_000 }, () => {
  it("asks for what runs and keeps a slow wolf busy until it is gone", async () => {
    let hang = false;
    let asked: unknown;
    const wolfd = createServer((req, res) => {
      asked = req.headers["x-wolfpack-running"];
      if (hang) return;
      res.end(JSON.stringify({ wolves: [{ name: "wolfa", status: "busy" }], running: [{}, { title: "build-check", subagent: true }] }));
    });
    await new Promise<void>((r) => wolfd.listen(0, "127.0.0.1", r));
    const m = makeWolves("wolfa");
    root = m.root;
    const script = join(root, "announce.mjs");
    const url = `http://127.0.0.1:${(wolfd.address() as { port: number }).port}`;
    writeFileSync(script, `console.log("wolfd: wolfa serving ${url}"); setInterval(() => {}, 1000);`);
    sup = new Supervisor({ wolves: m.wolves, command: [process.execPath, script], log: () => {} });
    sup.start();
    await sup.whenSettled();
    const running = [{}, { title: "build-check", subagent: true }];
    try {
      expect(await sup.wolfRunning("wolfa")).toEqual(running);
      expect(asked).toBe("1");
      hang = true;
      expect(await sup.wolfRunning("wolfa")).toEqual(running);
      wolfd.closeAllConnections();
      await new Promise((r) => wolfd.close(r));
      expect(await sup.wolfRunning("wolfa")).toBe(false);
    } finally {
      wolfd.closeAllConnections();
      wolfd.close();
    }
  });
});
