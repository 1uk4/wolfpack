import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InventoryEntrySchema, LinkReportSchema, type InventoryEntry } from "@wolfpack/protocol";
import type { UpdateState } from "@wolfpack/client/runtime";
import { afterEach, describe, expect, it } from "vitest";
import { createPresenceReporter } from "./presence.js";
import type { ChildStatus } from "./supervisor.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanup.splice(0)) c();
});
const body = JSON.stringify({ ok: true, service: "wolfd", version: "0.1.15", uptimeS: 120, lag: { p99Ms: 2.4, maxMs: 9 } });
function stub(listen: number | string, healthz = body, pid?: number): Promise<Server> {
  const s = createServer((req, res) => {
    if (req.url === "/healthz") res.writeHead(200, { "Content-Type": "application/json", ...(pid ? { "x-wolfd-pid": String(pid) } : {}) }).end(healthz);
    else res.writeHead(404).end();
  });
  cleanup.push(() => s.close());
  return new Promise((r) => s.listen(listen as never, () => r(s)));
}
const child = (name: string, url: string | null): ChildStatus => ({
  name,
  state: "online",
  pid: 1,
  url,
  adopted: false,
  restarts: 0,
  failures: 0,
  nextRestartInMs: null,
  logFile: "",
});

function reporter(
  children: ReturnType<typeof child>[],
  over: {
    enabled?: boolean;
    keys?: () => InventoryEntry["keys"];
    busy?: (name: string) => Promise<boolean>;
    transport?: (name: string) => "api" | "subscription";
    updateState?: () => UpdateState | undefined;
    components?: () => Record<string, string> | undefined;
    load?: Parameters<typeof createPresenceReporter>[0]["load"];
    tokens?: Parameters<typeof createPresenceReporter>[0]["tokens"];
    loadDeadlineMs?: number;
  } = {},
) {
  const sent: InventoryEntry[][] = [];
  const r = createPresenceReporter({
    hostId: "my-hub-wolves",
    machine: "my-hub",
    version: "0.1.5",
    channel: () => "main",
    children: () => children,
    send: (entries) => (sent.push(entries), true),
    enabled: () => over.enabled ?? true,
    ...(over.keys ? { keys: over.keys } : {}),
    ...(over.busy ? { busy: over.busy } : {}),
    ...(over.updateState ? { updateState: over.updateState } : {}),
    ...(over.components ? { components: over.components } : {}),
    ...(over.transport ? { transport: over.transport } : {}),
    ...(over.load ? { load: over.load } : {}),
    ...(over.tokens ? { tokens: over.tokens } : {}),
    ...(over.loadDeadlineMs ? { loadDeadlineMs: over.loadDeadlineMs } : {}),
    probeTimeoutMs: 300,
    intervalMs: 3_600_000,
  });
  cleanup.push(() => r.stop());
  return { r, sent };
}

describe("workerd presence reporter", () => {
  it("reports itself and each wolfd's own version and measured response, over TCP and a unix socket; an unanswering wolf has no version", async () => {
    const tcp = await stub(0);
    const dir = mkdtempSync(join(tmpdir(), "probe-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    await stub(join(dir, "serve.sock"));
    const port = (tcp.address() as { port: number }).port;
    const { r, sent } = reporter([
      child("tcpwolf", `http://127.0.0.1:${port}`),
      child("sockwolf", `unix:${join(dir, "serve.sock")}`),
      child("deadwolf", "http://127.0.0.1:1"),
      child("nourl", null),
    ]);
    await r.report();
    const e = sent.at(-1)!;
    expect(e[0]).toEqual({ machine: "my-hub", kind: "workerd", id: "my-hub-wolves", version: "0.1.5", channel: "main", uptimeS: expect.any(Number) });
    const wolfd = (id: string) => e.find((x) => x.kind === "wolfd" && x.id === id)!;
    for (const id of ["tcpwolf", "sockwolf"]) {
      expect(wolfd(id)).toMatchObject({ machine: "my-hub", parent: "my-hub-wolves", version: "0.1.15", uptimeS: 120, lagMs: 2, channel: "main" });
      expect(typeof wolfd(id).responseMs).toBe("number");
    }
    expect(wolfd("deadwolf").version).toBeUndefined();
    expect(wolfd("deadwolf").responseMs).toBeUndefined();
    expect(wolfd("nourl")).toMatchObject({ parent: "my-hub-wolves" });
    expect(wolfd("nourl").version).toBeUndefined();
  });

  it("reports machine load on the workerd entry and each online wolf's process-tree memory and CPU on its wolfd entry; the schema accepts both", async () => {
    // An adopted wolfd: the supervisor does not know its pid, so its healthz pid finds the process tree.
    const adopted = await stub(0, JSON.stringify({ ok: true, service: "wolfd", version: "0.1.15" }), 4242);
    const asked: { name: string; pid: number }[][] = [];
    const machine = { cores: 8, cpuPct: 42.5, memPct: 81, memUsedMb: 12_000, memTotalMb: 15_000, diskPct: 50, diskUsedGb: 100, diskTotalGb: 200 };
    const { r, sent } = reporter(
      [
        child("spawned", null),
        { ...child("adopted", `http://127.0.0.1:${(adopted.address() as { port: number }).port}`), pid: null, adopted: true },
        { ...child("down", null), state: "failed" },
      ],
      {
        load: async (roots) => {
          asked.push(roots);
          return { machine, wolves: new Map(roots.map((x) => [x.name, { rssMb: x.pid === 4242 ? 900 : 300, cpuPct: 12.5 }])) };
        },
      },
    );
    await r.report();
    expect(asked.at(-1)).toEqual([
      { name: "spawned", pid: 1 },
      { name: "adopted", pid: 4242 },
    ]); // an offline wolf is not measured
    const e = sent.at(-1)!;
    expect(e[0]!.load).toEqual(machine);
    expect(e.find((x) => x.id === "spawned")).toMatchObject({ rssMb: 300, cpuPct: 12.5 });
    expect(e.find((x) => x.id === "adopted")).toMatchObject({ rssMb: 900, cpuPct: 12.5 });
    expect(e.find((x) => x.id === "adopted")).not.toHaveProperty("pid"); // the pid only finds the tree; it is not reported
    expect(e.find((x) => x.id === "down")!.rssMb).toBeUndefined();
    expect(LinkReportSchema.parse({ t: "report", entries: e }).entries).toEqual(e);
  });

  it("a failing load measurement still sends the report, without load fields", async () => {
    const { r, sent } = reporter([child("w", null)], { load: async () => Promise.reject(new Error("ps gone")) });
    await r.report();
    const e = sent.at(-1)!;
    expect(e[0]!.load).toBeUndefined();
    expect(e[1]!.rssMb).toBeUndefined();
  });

  it("sends the report on time without load fields when the load sampler hangs", async () => {
    const { r, sent } = reporter([child("w", null)], { load: () => new Promise(() => {}), loadDeadlineMs: 50 });
    await r.report();
    const e = sent.at(-1)!;
    expect(e).toHaveLength(2);
    expect(e[0]!.load).toBeUndefined();
    expect(e[1]!.rssMb).toBeUndefined();
  });

  it("sends the report without load when the sampler misses the deadline and then rejects, with no unhandled rejection", async () => {
    const unhandled: unknown[] = [];
    const on = (e: unknown) => unhandled.push(e);
    process.on("unhandledRejection", on);
    try {
      const { r, sent } = reporter([child("w", null)], {
        load: () => new Promise((_, rej) => setTimeout(() => rej(new Error("late")), 80)),
        loadDeadlineMs: 20,
      });
      await r.report();
      expect(sent.at(-1)![0]!.load).toBeUndefined();
      await new Promise((r2) => setTimeout(r2, 150));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", on);
    }
  });

  it("reports each wolf's last-24 h tokens on its wolfd entry; a wolf with none, or a failing ledger read, carries no tokens24h", async () => {
    const { r, sent } = reporter([child("busy", null), child("quiet", null)], { tokens: () => new Map([["busy", { input: 1200, output: 300, usd: 0.42 }]]) });
    await r.report();
    const e = sent.at(-1)!;
    expect(e.find((x) => x.id === "busy")!.tokens24h).toEqual({ input: 1200, output: 300, usd: 0.42 });
    expect(e.find((x) => x.id === "quiet")!.tokens24h).toBeUndefined();
    expect(e[0]!.tokens24h).toBeUndefined();
    expect(InventoryEntrySchema.safeParse(e.find((x) => x.id === "busy")).success).toBe(true);

    const failing = reporter([child("busy", null)], {
      tokens: () => {
        throw new Error("ledger gone");
      },
    });
    await failing.r.report();
    expect(failing.sent.at(-1)![1]!.tokens24h).toBeUndefined();
  });

  it("reports per-slot key presence on the workerd entry only, and the entry schema accepts it", async () => {
    const keys = [
      { slot: "anthropic", present: true, masked: "••••abcd", source: "pack" as const, shadowsEnv: true },
      { slot: "deepgram", present: false },
    ];
    const { r, sent } = reporter([child("nourl", null)], { keys: () => keys });
    await r.report();
    const e = sent.at(-1)!;
    expect(e[0]!.keys).toEqual(keys);
    expect(e[1]!.keys).toBeUndefined();
    expect(InventoryEntrySchema.safeParse(e[0]).success).toBe(true);
  });

  it("marks each wolfd that is mid-reply as busy, so the Pack can warn before a restart", async () => {
    const { r, sent } = reporter([child("talking", null), child("idle", null)], { busy: async (n) => n === "talking" });
    await r.report();
    const e = sent.at(-1)!;
    expect(e.find((x) => x.id === "talking")!.busy).toBe(true);
    expect(e.find((x) => x.id === "idle")!.busy).toBeUndefined();
    expect(InventoryEntrySchema.safeParse(e.find((x) => x.id === "talking")).success).toBe(true);
  });

  it("reports each wolfd's transport so the Pack knows which wolves take the Anthropic key", async () => {
    const { r, sent } = reporter([child("bridge", null), child("metered", null)], { transport: (n) => (n === "metered" ? "api" : "subscription") });
    await r.report();
    const e = sent.at(-1)!;
    expect(e.find((x) => x.id === "bridge")!.transport).toBe("subscription");
    expect(e.find((x) => x.id === "metered")!.transport).toBe("api");
    expect(e[0]!.transport).toBeUndefined();
    expect(InventoryEntrySchema.safeParse(e.find((x) => x.id === "metered")).success).toBe(true);
  });

  it("gives up on a wolfd that drips its response past the overall deadline, ignores an oversized body, and a non-http url", async () => {
    const drip = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      const t = setInterval(() => res.write(" "), 40);
      res.on("close", () => clearInterval(t));
    });
    cleanup.push(() => drip.close());
    await new Promise<void>((r) => drip.listen(0, () => r()));
    const big = createServer((_req, res) => res.writeHead(200).end(JSON.stringify({ version: "9.9.9", pad: "x".repeat(200_000) })));
    cleanup.push(() => big.close());
    await new Promise<void>((r) => big.listen(0, () => r()));
    const p = (s: Server) => (s.address() as { port: number }).port;
    const { r, sent } = reporter([
      child("drip", `http://127.0.0.1:${p(drip)}`),
      child("big", `http://127.0.0.1:${p(big)}`),
      child("ftp", "ftp://127.0.0.1:21"),
    ]);
    const t0 = Date.now();
    await r.report();
    expect(Date.now() - t0).toBeLessThan(1_500);
    const e = sent.at(-1)!;
    for (const id of ["drip", "big", "ftp"]) expect(e.find((x) => x.id === id)!.version).toBeUndefined();
  });

  it("puts the host's failed or installing update state on its own workerd entry only", async () => {
    const failed: UpdateState = {
      target: "pack",
      host: "my-hub",
      component: "workerd",
      state: "failed",
      current: "0.1.9",
      latest: "0.1.10",
      progress: null,
      lastCheck: null,
      channel: "stable",
      auto: "on",
      error: { code: "checksum", message: "The download did not match.", retryable: true },
    };
    const { r, sent } = reporter([child("alpha", null)], { updateState: () => failed });
    await r.report();
    expect(sent[0]!.find((e) => e.kind === "workerd")!.updateState).toEqual(failed);
    expect(sent[0]!.find((e) => e.kind === "wolfd")!.updateState).toBeUndefined();
  });

  it("carries the bundle's per-component versions on the workerd entry only", async () => {
    const { r, sent } = reporter([child("alpha", null)], { components: () => ({ hubd: "0.2.0", console: "0.3.4" }) });
    await r.report();
    expect(sent[0]!.find((e) => e.kind === "workerd")!.components).toEqual({ hubd: "0.2.0", console: "0.3.4" });
    expect(sent[0]!.find((e) => e.kind === "wolfd")!.components).toBeUndefined();
  });

  it("sends nothing until the hub's welcome advertised inventory", async () => {
    const { r, sent } = reporter([], { enabled: false });
    await r.report();
    expect(sent).toEqual([]);
  });
});

describe("workerd presence wolves[]", () => {
  /** A wolfd stand-in whose /healthz can be made to hang (accepts the connection, never answers). */
  async function toggled() {
    let hang = false;
    let hangNext = 0;
    const s = createServer((req, res) => {
      if (hang || hangNext-- > 0) return; // hung: no answer
      if (req.url === "/healthz") res.writeHead(200, { "Content-Type": "application/json" }).end(body);
      else res.writeHead(404).end();
    });
    cleanup.push(() => (s.closeAllConnections(), s.close()));
    await new Promise<void>((r) => s.listen(0, () => r()));
    return { url: `http://127.0.0.1:${(s.address() as { port: number }).port}`, hang: (v: boolean) => (hang = v), hangNext: (n: number) => (hangNext = n) };
  }
  function presenceReporter(children: ReturnType<typeof child>[], watchMs?: number) {
    const sent: Array<{ name: string; state: string; threads: unknown[] }[] | undefined> = [];
    const r = createPresenceReporter({
      hostId: "my-hub-wolves",
      machine: "my-hub",
      channel: () => "main",
      children: () => children,
      send: (_entries, wolves) => (sent.push(wolves), true),
      enabled: () => true,
      probeTimeoutMs: 200,
      intervalMs: 3_600_000,
      ...(watchMs ? { watchMs } : {}),
    });
    cleanup.push(() => r.stop());
    return { r, sent };
  }

  it("a wolfd that answers its probe is reported online and one that hangs or is unreachable offline with no threads", async () => {
    const up = await toggled();
    const hung = await toggled();
    hung.hang(true);
    const { r, sent } = presenceReporter([child("alpha", up.url), child("ranger", hung.url), child("howler", "http://127.0.0.1:1")]);
    await r.report();
    expect(sent.at(-1)).toEqual([
      { name: "alpha", state: "online", threads: [] },
      { name: "ranger", state: "offline", threads: [] },
      { name: "howler", state: "offline", threads: [] },
    ]);
  });

  it("carries a wolfd's healthz threads into its report with only the allowed keys, and drops an invalid entry", async () => {
    const threads = [
      { id: "t1", waiting: 2, step: "tool", task: "work-demo-abc", focus: { workspace: "acme", itemId: null, since: 5 }, text: "secret-text" },
      { id: "", waiting: 1 },
      { id: "t2", waiting: -3 },
      { id: "t3", waiting: 0, step: "running" },
    ];
    const s = createServer((_req, res) =>
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true, service: "wolfd", version: "0.1.15", threads })),
    );
    cleanup.push(() => (s.closeAllConnections(), s.close()));
    await new Promise<void>((r) => s.listen(0, () => r()));
    const url = `http://127.0.0.1:${(s.address() as { port: number }).port}`;
    const { r, sent } = presenceReporter([child("alpha", url)]);
    await r.report();
    expect(sent.at(-1)).toEqual([
      {
        name: "alpha",
        state: "online",
        threads: [
          { id: "t1", waiting: 2, step: "tool", task: "work-demo-abc", focus: { workspace: "acme", itemId: null, since: 5 } },
          { id: "t3", waiting: 0, step: "running" },
        ],
      },
    ]);
  });

  it("carries a wolfd's healthz plug-in providers into its inventory entry and drops an invalid provider", async () => {
    const providers = [
      { provider: "acme", label: "Acme", models: [{ id: "m1", label: "M One", price: { input: 1, output: 2 } }] },
      { provider: "", label: "bad", models: [] },
    ];
    const s = createServer((_req, res) =>
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true, version: "0.1.15", providers })),
    );
    cleanup.push(() => (s.closeAllConnections(), s.close()));
    await new Promise<void>((r) => s.listen(0, () => r()));
    const url = `http://127.0.0.1:${(s.address() as { port: number }).port}`;
    let entries: any[] = [];
    const r = createPresenceReporter({
      hostId: "h",
      machine: "m",
      channel: () => "main",
      children: () => [child("alpha", url)],
      send: (e) => ((entries = e), true),
      enabled: () => true,
      intervalMs: 3_600_000,
    });
    cleanup.push(() => r.stop());
    await r.report();
    expect(entries.find((e) => e.kind === "wolfd").providers).toEqual([providers[0]]);
  });

  it("sends one report frame that validates against the link schema, with a hung wolfd offline and no threads", async () => {
    const up = await toggled();
    const hung = await toggled();
    hung.hang(true);
    const frames: unknown[] = [];
    const r = createPresenceReporter({
      hostId: "my-hub-wolves",
      machine: "my-hub",
      channel: () => "main",
      children: () => [child("alpha", up.url), child("ranger", hung.url)],
      send: (entries, wolves) => (frames.push({ t: "report", entries, wolves }), true),
      enabled: () => true,
      probeTimeoutMs: 200,
      intervalMs: 3_600_000,
    });
    cleanup.push(() => r.stop());
    await r.report();
    const f = LinkReportSchema.parse(frames.at(-1));
    expect(f.wolves).toEqual([
      { name: "alpha", state: "online", threads: [] },
      { name: "ranger", state: "offline", threads: [] },
    ]);
  });

  it("sends a report as soon as a wolfd stops answering, without waiting for the 30 s cadence", async () => {
    const w = await toggled();
    const { r, sent } = presenceReporter([child("alpha", w.url)], 40);
    await r.report();
    expect(sent.at(-1)).toEqual([{ name: "alpha", state: "online", threads: [] }]);
    w.hang(true);
    const end = Date.now() + 3000;
    while (sent.at(-1)?.[0]?.state !== "offline" && Date.now() < end) await new Promise((x) => setTimeout(x, 25));
    expect(sent.at(-1)).toEqual([{ name: "alpha", state: "offline", threads: [] }]);
  });

  it("one missed probe does not report a wolf offline (it takes two in a row)", async () => {
    const w = await toggled();
    const { r, sent } = presenceReporter([child("alpha", w.url)], 40);
    await r.report();
    const before = sent.length;
    w.hangNext(1);
    await new Promise((x) => setTimeout(x, 900));
    expect(sent.slice(before).some((s) => s?.[0]?.state === "offline")).toBe(false);
  });

  it("reports a wolf that appears after an empty first report without waiting for the 30 s cadence", async () => {
    const w = await toggled();
    const kids: ReturnType<typeof child>[] = [];
    const { r, sent } = presenceReporter(kids, 40);
    await r.report();
    expect(sent.at(-1)).toEqual([]);
    kids.push(child("alpha", w.url));
    const end = Date.now() + 3000;
    while (sent.at(-1)?.length !== 1 && Date.now() < end) await new Promise((x) => setTimeout(x, 25));
    expect(sent.at(-1)).toEqual([{ name: "alpha", state: "online", threads: [] }]);
  });
});
