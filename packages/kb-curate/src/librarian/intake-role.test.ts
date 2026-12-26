/** Intake re-check of the contribute role and decision receipts (work-wolfpack-IpSnn6G). */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Engine } from "@wolfpack/engine";
import { sweep, type SweepEvent } from "./sweep/sweep.js";
import { listParked } from "./state/park.js";
import type { KbRoots } from "@wolfpack/kb-store/shared";

const at = (score: number): number[] => [score, Math.sqrt(1 - score * score), 0];

describe("intake role re-check and receipts", () => {
  let base: string;
  let roots: KbRoots;
  let events: SweepEvent[];
  let n = 0;
  const inbox = () => join(roots.opsRoot, "inbox", "w1");
  const receipt = (topic: string, k: number) =>
    readFileSync(join(roots.opsRoot, "receipts", "w1", `${topic}-c0de${k.toString(16).padStart(6, "0")}.md`), "utf-8");
  const engine = {
    call: vi.fn(async (step: string, schema: { parse: (v: unknown) => unknown }) => {
      if (step === "classifyToSection") return schema.parse({ section: "NEW", confidence: "low" });
      return schema.parse({
        title: "Topic",
        kind: { type: "fact" },
        summary: "s",
        detail: "d",
        confidence: "high",
        facets: {},
        properties: {},
        proposedRelations: [],
      });
    }),
    usage: { summarize: () => ({}) },
  } as unknown as Engine;
  const drop = (topic: string, body = `body ${n + 1}`, extra = "") =>
    writeFileSync(
      join(inbox(), `${topic}-${++n}.md`),
      `---\nfrom: w1\nden_topic_id: ${topic}\ncontent_hash: sha256:c0de${n.toString(16).padStart(6, "0")}\nprev_hash: null\ndomain_hint: wp\n${extra}---\n\n# ${topic}\n\n${body}\n`,
    );
  const run = (extra: Record<string, unknown> = {}, scores: Record<string, number> = {}) =>
    sweep({
      engine,
      roots,
      notify: () => {},
      onEvent: (e) => events.push(e),
      getEmbedder: () => ({ embed: async () => [1, 0, 0] }),
      loadEntryVectors: async () => Object.entries(scores).map(([entryId, s]) => ({ entryId, domain: "wp", vector: at(s) })) as never,
      ...extra,
    });
  const item = () => events.filter((e): e is Extract<SweepEvent, { type: "item" }> => e.type === "item");

  beforeEach(() => {
    events = [];
    n = 0;
    base = mkdtempSync(join(tmpdir(), "kb-role-"));
    roots = { kbBase: join(base, "base"), opsRoot: join(base, "ops"), denLocal: join(base, "den") };
    mkdirSync(inbox(), { recursive: true });
    mkdirSync(join(roots.kbBase, "domains", "wp", "entries"), { recursive: true });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ embedding: [1, 0, 0] }))),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(base, { recursive: true, force: true });
  });

  it("parks an item whose contributor lost the role, with the reason, keeping it visible", async () => {
    drop("alpha");
    await run({ contributeGate: (c: { from: string }) => `wolf ${c.from} has no contribute role on workspace wp` });
    expect(item()[0]).toMatchObject({ outcome: "parked", decision: { outcome: "parked" } });
    expect(listParked(roots)).toEqual([{ wolf: "w1", file: "alpha-1.md" }]);
    expect(existsSync(join(inbox(), "alpha-1.md"))).toBe(false);
    expect(receipt("alpha", 1)).toMatch(/^decision: parked$/m);
    expect(receipt("alpha", 1)).toMatch(/^reason: wolf w1 has no contribute role/m);
  });

  it("gates only wolf-submitted items: an operator-submitted one is applied, an old one with no submitter is gated as a wolf", async () => {
    drop("op", "operator body", "submitter: operator\n");
    await run({ contributeGate: () => "gate refuses" });
    expect(item()[0]).toMatchObject({ outcome: "create" });
    events.length = 0;
    drop("old", "old body");
    await run({ contributeGate: () => "gate refuses" });
    expect(item()[0]).toMatchObject({ outcome: "parked" });
  });

  it("a reject receipt carries decision: reject and the reason", async () => {
    writeFileSync(
      join(inbox(), "upd-1.md"),
      `---
from: w1
den_topic_id: upd
change: update
base_hash: sha256:aaaaaa
targets: kb-wp-AAAAAAA
content_hash: sha256:c0de000001
prev_hash: null
domain_hint: wp
---

@@ diff @@
`,
    );
    await run();
    expect(item()[0]).toMatchObject({ outcome: "reject" });
    expect(receipt("upd", 1)).toMatch(/^decision: reject$/m);
    expect(receipt("upd", 1)).toMatch(/^reason: update_target_gone/m);
  });

  it("receipts carry the decision and the target entry id for create and merge", async () => {
    drop("alpha");
    await run();
    const id = item()[0].entryId!;
    expect(receipt("alpha", 1)).toMatch(/^decision: create$/m);
    expect(receipt("alpha", 1)).toContain(`target_id: ${id}`);
    drop("alpha");
    await run({}, { [id]: 0.9 });
    expect(receipt("alpha", 2)).toMatch(/^decision: merge$/m);
    expect(receipt("alpha", 2)).toContain(`target_id: ${id}`);
  });
});
