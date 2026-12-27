/** Pending promotes: drain() lets shutdown wait for a record that nobody awaited (the graduation announce fires it and moves on). */
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPendingPromotes } from "./pending-promotes.js";

const tmp: string[] = [];
afterEach(() => {
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

describe("pending promotes drain", () => {
  it("resolves only after an un-awaited record has written its file and finished delivering", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-pending-"));
    tmp.push(dir);
    let runs = 0;
    const p = createPendingPromotes({
      dataDir: dir,
      now: () => new Date("2026-12-03T10:00:00Z"),
      run: async () => {
        runs++;
        return { status: 409, body: { id: "c-1", ok: false, code: "not_sent_offline" } };
      },
    });
    void p.record({ itemId: "work-x-1", wolf: "alpha", host: "acme" });
    await p.drain();
    expect(JSON.parse(readFileSync(join(dir, "pending-promotes.json"), "utf8"))).toMatchObject({ v: 1, items: [{ itemId: "work-x-1", host: "acme" }] });
    expect(runs).toBe(1);
  });

  it("gives up waiting after the bound when a machine command never answers, and logs once", async () => {
    vi.useFakeTimers();
    try {
      const dir = mkdtempSync(join(tmpdir(), "hubd-pending-"));
      tmp.push(dir);
      const logs: string[] = [];
      const p = createPendingPromotes({
        dataDir: dir,
        now: () => new Date("2026-12-03T10:00:00Z"),
        run: () => new Promise(() => undefined),
        log: (m) => logs.push(m),
      });
      void p.record({ itemId: "work-x-1", wolf: "alpha", host: "acme" });
      let done = false;
      void p.drain().then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(4_900);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect(done).toBe(true);
      expect(logs.filter((l) => /drain/.test(l))).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("awaits a persist that starts while it is already draining", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-pending-"));
    tmp.push(dir);
    const p = createPendingPromotes({
      dataDir: dir,
      now: () => new Date("2026-12-03T10:00:00Z"),
      run: async () => ({ status: 409, body: { id: "c-1", ok: false, code: "not_sent_offline" } }),
    });
    void p.record({ itemId: "work-x-1", wolf: "alpha", host: "acme" });
    const drained = p.drain();
    void p.record({ itemId: "work-x-2", wolf: "alpha", host: "acme" });
    await drained;
    const items = (JSON.parse(readFileSync(join(dir, "pending-promotes.json"), "utf8")) as { items: { itemId: string }[] }).items;
    expect(items.map((i) => i.itemId).sort()).toEqual(["work-x-1", "work-x-2"]);
  });
});

const DAY = 86_400_000;
function setup(o: { wolvesOf?: (host: string) => string[] } = {}) {
  let t = Date.parse("2026-12-01T10:00:00Z");
  const sent: string[] = [];
  const logs: string[] = [];
  const p = createPendingPromotes({
    dataDir: mkdtempSync(join(tmpdir(), "pp-")),
    now: () => new Date(t),
    retryMs: 15_000,
    ...(o.wolvesOf ? { wolvesOf: o.wolvesOf } : {}),
    log: (m) => logs.push(m),
    // The machine is away: every send answers not_sent_offline.
    run: async (_h, r) => {
      sent.push(r.args.workId);
      return { status: 200, body: { id: "c", ok: false, code: "not_sent_offline", message: "offline" } as never };
    },
  });
  return {
    p,
    sent,
    logs,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe("pending promotes", () => {
  it("drops a marker older than 30 days without sending it, and says so", async () => {
    const s = setup();
    await s.p.record({ itemId: "work-wolfpack-old00001", wolf: "alpha", host: "h1" });
    expect(s.sent).toHaveLength(1); // tried at approval, machine away: marker kept
    s.advance(31 * DAY);
    await s.p.deliver("h1");
    expect(s.sent).toHaveLength(1);
    expect(s.p.list()).toEqual([]);
    expect(s.logs.join("\n")).toContain("work-wolfpack-old00001");
  });

  it("drops the marker of a wolf that is missing from the machine's reported wolves", async () => {
    let here = ["alpha"];
    const s = setup({ wolvesOf: () => here });
    await s.p.record({ itemId: "work-wolfpack-gone0001", wolf: "alpha", host: "h1" });
    here = ["beta"]; // the machine reported its wolves and alpha is not among them
    s.advance(20_000);
    await s.p.deliver("h1");
    expect(s.p.list()).toEqual([]);
    expect(s.sent).toHaveLength(1);
  });

  it("keeps the marker while the machine has reported no wolves yet", async () => {
    const s = setup({ wolvesOf: () => [] });
    await s.p.record({ itemId: "work-wolfpack-keep0001", wolf: "alpha", host: "h1" });
    s.advance(20_000);
    await s.p.deliver("h1", { force: true });
    expect(s.p.list()).toHaveLength(1);
    expect(s.sent).toHaveLength(2);
  });

  it("waits the retry gap after an offline answer, so a stream of reports sends one command", async () => {
    const s = setup();
    await s.p.record({ itemId: "work-wolfpack-gap00001", wolf: "alpha", host: "h1" });
    await s.p.deliver("h1");
    expect(s.sent).toHaveLength(1);
    s.advance(16_000);
    await s.p.deliver("h1");
    expect(s.sent).toHaveLength(2);
  });

  it("sends once when a record and a forced delivery for the same machine start together", async () => {
    let runs = 0;
    let away = true;
    const p = createPendingPromotes({
      dataDir: mkdtempSync(join(tmpdir(), "pp-")),
      now: () => new Date("2026-12-01T10:00:00Z"),
      wolvesOf: () => ["alpha"],
      run: async () => {
        runs++;
        await new Promise((r) => setTimeout(r, 5));
        return { status: 200, body: (away ? { id: "c", ok: false, code: "not_sent_offline" } : { id: "c", ok: true, data: { status: "started" } }) as never };
      },
    });
    await p.record({ itemId: "work-wolfpack-race0001", wolf: "alpha", host: "h1" }); // machine away: marker stays
    away = false;
    runs = 0;
    await Promise.all([p.record({ itemId: "work-wolfpack-race0001", wolf: "alpha", host: "h1" }), p.deliver("h1", { force: true })]);
    expect(runs).toBe(1);
  });
});

describe("pending promotes file", () => {
  const mk = (dir: string) =>
    createPendingPromotes({
      dataDir: dir,
      now: () => new Date("2026-12-03T10:00:00Z"),
      run: async () => ({ status: 409, body: { id: "c", ok: false, code: "not_sent_offline" } }),
    });

  it("writes compact JSON with no trailing newline", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-pending-"));
    tmp.push(dir);
    const p = mk(dir);
    await p.record({ itemId: "work-x-1", wolf: "alpha", host: "acme" });
    const raw = readFileSync(join(dir, "pending-promotes.json"), "utf8");
    expect(raw.startsWith('{"v":1,"items":[{"itemId":"work-x-1"')).toBe(true);
    expect(raw.endsWith("}]}")).toBe(true);
    expect(readdirSync(dir)).toEqual(["pending-promotes.json"]);
  });

  it("loads a hand-written file, keeps only valid markers, and starts empty on a missing or corrupt file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-pending-"));
    tmp.push(dir);
    const p = mk(dir);
    await p.load();
    expect(p.list()).toEqual([]);
    writeFileSync(join(dir, "pending-promotes.json"), '{"v":1,"items":[{"itemId":"work-x-2","wolf":"a","host":"h"},{"itemId":5}]}');
    await p.load();
    expect(p.list().map((i) => i.itemId)).toEqual(["work-x-2"]);
    writeFileSync(join(dir, "pending-promotes.json"), "garbage");
    await p.load();
    expect(p.list()).toEqual([]);
  });
});

describe("pending promotes exact bytes", () => {
  it("writes one marker as exactly these bytes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-pending-"));
    tmp.push(dir);
    const p = createPendingPromotes({
      dataDir: dir,
      now: () => new Date("2026-12-03T10:00:00Z"),
      run: async () => ({ status: 409, body: { id: "c", ok: false, code: "not_sent_offline" } }),
    });
    await p.record({ itemId: "work-x-1", wolf: "alpha", host: "acme" });
    expect(readFileSync(join(dir, "pending-promotes.json"), "utf8")).toBe(
      '{"v":1,"items":[{"itemId":"work-x-1","wolf":"alpha","host":"acme","graduatedAt":"2026-12-03T10:00:00.000Z"}]}',
    );
  });
});
