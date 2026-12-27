/** readAsync: same answer as read(), shared in-flight work, and a 50k-event ledger never blocks the event loop for long. */
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const ledgerReads = vi.hoisted(() => ({ n: 0 }));
// pass-through spy (the real reader still runs): counts ledger reads
vi.mock("@wolfpack/kb-curate/librarian", async (orig) => {
  const m = await orig<typeof import("@wolfpack/kb-curate/librarian")>();
  return {
    ...m,
    readLedgerAsync: (...a: Parameters<typeof m.readLedgerAsync>) => {
      ledgerReads.n++;
      return m.readLedgerAsync(...a);
    },
  };
});
import { ledgerFile } from "@wolfpack/kb-store/shared";
import { hubRoots } from "../../ports/layout.js";
import { createKbActivity } from "./kb-activity.js";

const tmp: string[] = [];
afterEach(() => {
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

function ledger(n: number): string {
  const lines: string[] = [];
  const t = (i: number) => new Date(Date.UTC(2026, 10, 1) + i * 1000).toISOString();
  for (let i = 0; i < n; i++) {
    const id = `e${String(i).padStart(7, "0")}`;
    const entryId = `kb-${i % 5000}`;
    const k = i % 4;
    if (k === 0) lines.push(JSON.stringify({ t: "contribution", id, at: t(i), from: `w${i % 3}`, denTopicId: `d${i}`, hash: `h${i}`, prevHash: null }));
    else if (k === 1) lines.push(JSON.stringify({ t: "entry_written", id, at: t(i), entryId, canonicalId: entryId, action: "create" }));
    else if (k === 2)
      lines.push(JSON.stringify({ t: "decision", id, at: t(i), from: `w${i % 3}`, denTopicId: `d${i - 2}`, hash: `h${i - 2}`, outcome: "create", entryId }));
    else lines.push(JSON.stringify({ t: "entry_placed", id, at: t(i), entryId, sectionId: "s1" }));
  }
  return lines.join("\n") + "\n";
}

function setup(n: number, extra: Parameters<typeof createKbActivity>[1] = {}) {
  const dir = mkdtempSync(join(tmpdir(), "kbact-async-"));
  tmp.push(dir);
  const roots = hubRoots(dir);
  mkdirSync(dirname(ledgerFile(roots)), { recursive: true });
  writeFileSync(ledgerFile(roots), ledger(n));
  const act = createKbActivity({ roots, inboxRoot: join(dir, "inbox"), receiptsRoot: join(dir, "receipts"), now: () => Date.UTC(2026, 10, 30) }, extra);
  return { act, roots };
}

async function run(n: number) {
  const { act } = setup(n);
  let maxGap = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    maxGap = Math.max(maxGap, now - last);
    last = now;
  }, 5);
  const s = performance.now();
  const [a, b] = await Promise.all([act.readAsync({ since: "all", limit: "200" }), act.readAsync({ since: "all", limit: "200" })]); // a re-issued request
  const total = performance.now() - s;
  clearInterval(timer);
  return { act, a, b, total, maxGap };
}

describe("kb activity readAsync", () => {
  it("answers like the sync read, and duplicate requests agree", async () => {
    const { act, a, b } = await run(2000);
    expect(b).toEqual(a);
    const { generatedAt: _g, ...sync } = act.read({ since: "all", limit: "200" });
    const { generatedAt: _h, ...async_ } = a;
    expect(async_.source.activityAsync).toBe(true); // capability flag: only the async read sets it
    expect(async_).toEqual({ ...sync, source: { ...sync.source, activityAsync: true } });
    expect(a.changes.domains[0].items.length).toBeGreaterThan(0);
  });

  it("50k events: the event loop is never blocked for a long stretch", async () => {
    const { total, maxGap, a } = await run(50_000);
    expect(a.decisions.total).toBeGreaterThan(0);
    expect(total).toBeGreaterThan(0);
    expect(maxGap).toBeLessThan(250); // generous: the fold is chunked, the ledger read and parse are incremental
  });

  it("shares one build between concurrent requests and rebuilds after an append", async () => {
    const { act, roots } = setup(400);
    const q = { since: "all", limit: "200" };
    ledgerReads.n = 0;
    const [a] = await Promise.all([act.readAsync(q), act.readAsync(q), act.readAsync(q)]);
    expect(ledgerReads.n).toBe(1);
    await act.readAsync(q);
    expect(ledgerReads.n).toBe(1); // unchanged ledger: served from the cache
    appendFileSync(
      ledgerFile(roots),
      JSON.stringify({
        t: "decision",
        id: "zz1",
        at: "2026-11-02T00:00:00.000Z",
        from: "wX",
        denTopicId: "dNew",
        hash: "hNew",
        outcome: "create",
        entryId: "kb-1",
      }) + "\n",
    );
    const c = await act.readAsync(q);
    expect(ledgerReads.n).toBe(2);
    expect(c.decisions.total).toBe(a.decisions.total + 1);
  });

  it("does not cache a failed build: the next request retries", async () => {
    const { act, roots } = setup(400);
    const file = ledgerFile(roots);
    const good = readFileSync(file, "utf8");
    rmSync(file);
    mkdirSync(file); // unreadable as a ledger: the build fails
    await expect(act.readAsync({ since: "all" })).rejects.toThrow();
    rmSync(file, { recursive: true });
    writeFileSync(file, good);
    const ok = await act.readAsync({ since: "all" });
    expect(ok.decisions.total).toBeGreaterThan(0);
  });
});
