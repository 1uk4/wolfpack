/** readAsync: same answer as read(), shared in-flight work, and a 50k-event ledger never blocks the event loop for long. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ledgerFile } from "@wolfpack/kb-store/shared";
import { hubRoots } from "../../ports/layout.js";
import { createKbActivity } from "./kb-activity.js";

const tmp: string[] = [];
afterEach(() => { while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true }); });

function ledger(n: number): string {
  const lines: string[] = [];
  const t = (i: number) => new Date(Date.UTC(2026, 10, 1) + i * 1000).toISOString();
  for (let i = 0; i < n; i++) {
    const id = `e${String(i).padStart(7, "0")}`;
    const entryId = `kb-${i % 5000}`;
    const k = i % 4;
    if (k === 0) lines.push(JSON.stringify({ t: "contribution", id, at: t(i), from: `w${i % 3}`, denTopicId: `d${i}`, hash: `h${i}`, prevHash: null }));
    else if (k === 1) lines.push(JSON.stringify({ t: "entry_written", id, at: t(i), entryId, canonicalId: entryId, action: "create" }));
    else if (k === 2) lines.push(JSON.stringify({ t: "decision", id, at: t(i), from: `w${i % 3}`, denTopicId: `d${i - 2}`, hash: `h${i - 2}`, outcome: "create", entryId }));
    else lines.push(JSON.stringify({ t: "entry_placed", id, at: t(i), entryId, sectionId: "s1" }));
  }
  return lines.join("\n") + "\n";
}

async function run(n: number) {
  const dir = mkdtempSync(join(tmpdir(), "kbact-async-"));
  tmp.push(dir);
  const roots = hubRoots(dir);
  mkdirSync(dirname(ledgerFile(roots)), { recursive: true });
  writeFileSync(ledgerFile(roots), ledger(n));
  const act = createKbActivity({ roots, inboxRoot: join(dir, "inbox"), receiptsRoot: join(dir, "receipts"), now: () => Date.UTC(2026, 10, 30) });
  let maxGap = 0;
  let last = performance.now();
  const timer = setInterval(() => { const now = performance.now(); maxGap = Math.max(maxGap, now - last); last = now; }, 5);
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
    expect(async_).toEqual(sync);
    expect(a.changes.domains[0].items.length).toBeGreaterThan(0);
  });

  it("50k events: no event-loop stretch near 100ms beyond the one linear fold", async () => {
    const { total, maxGap, a } = await run(50_000);
    console.log(`readAsync 50k: total ${total.toFixed(0)}ms, max event-loop gap ${maxGap.toFixed(0)}ms`);
    expect(a.decisions.total).toBeGreaterThan(0);
    expect(maxGap).toBeLessThan(100);
  });
});
