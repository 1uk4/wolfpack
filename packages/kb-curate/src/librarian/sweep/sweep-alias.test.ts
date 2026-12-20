import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Engine } from "@wolfpack/engine";
import { sweep } from "./sweep.js";
import { aliasClaim, claimHashes } from "./sweep-alias.js";
import { readLedger, appendLedger, foldRegistry } from "@wolfpack/kb-store/store";
import { ev } from "@wolfpack/kb-store/shared";
import type { KbRoots } from "@wolfpack/kb-store/shared";

describe("sweep: missing alias target creates fresh entry", () => {
  let base: string;
  let roots: KbRoots;
  const notes: string[] = [];
  const inbox = () => join(roots.opsRoot, "inbox", "w1");
  const entries = () => join(roots.kbBase, "domains", "wp", "entries");
  const receipts = () => join(roots.opsRoot, "receipts", "w1");

  const engine = {
    call: vi.fn(async (step: string, schema: { parse: (v: unknown) => unknown }) => {
      if (step === "classifyToSection") {
        return schema.parse({ section: "NEW", confidence: "low" });
      }
      return schema.parse({
        title: "Memory topic",
        kind: { type: "fact" },
        summary: "A den memory topic",
        detail: "Some detail about this topic",
        confidence: "high",
        facets: {},
        properties: {},
        proposedRelations: [],
      });
    }),
    usage: { summarize: () => ({}) },
  } as unknown as Engine;

  beforeEach(() => {
    notes.length = 0;
    base = mkdtempSync(join(tmpdir(), "kb-alias-"));
    roots = {
      kbBase: join(base, "base"),
      opsRoot: join(base, "ops"),
      denLocal: join(base, "den"),
    };
    mkdirSync(inbox(), { recursive: true });
    mkdirSync(entries(), { recursive: true });
    mkdirSync(join(roots.opsRoot, "ledger"), { recursive: true });

    // Stub embedding to return a simple vector
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ embedding: [0.5, 0.5, 0.0] })))
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(base, { recursive: true, force: true });
  });

  const drop = (topic: string, hash: string, body: string) =>
    writeFileSync(
      join(inbox(), `${topic}-${hash}.md`),
      [
        "---",
        "from: w1",
        `den_topic_id: ${topic}`,
        "change: create",
        `content_hash: ${hash}`,
        "prev_hash: null",
        "domain_hint: wp",
        "submitted: 2026-10-10T01:00:00Z",
        "---",
        "",
        `# ${topic}`,
        "",
        body,
        "",
      ].join("\n")
    );

  const run = (vectors: Array<{ entryId: string; domain: string; vector: number[] }> = []) =>
    sweep({
      engine,
      roots,
      notify: (m) => notes.push(m),
      loadEntryVectors: async () => vectors as any,
    });

  it("creates a fresh entry when the aliased target entry is missing from disk", async () => {
    // Step 1: Create an initial entry on disk and seed ledger events that establish an alias
    const initialEntryId = "kb-wp-ALIASED1";
    const initialContent = [
      "---",
      `id: ${initialEntryId}`,
      "section: sec-wp-aaaaaa",
      "title: Original Topic",
      "---",
      "",
      "This is the original entry content.",
      "",
    ].join("\n");
    writeFileSync(join(entries(), `${initialEntryId}.md`), initialContent);

    // Seed the ledger with initial events that establish the alias
    appendLedger(roots, [
      ev.contribution({
        from: "w1",
        denTopicId: "t1",
        hash: "abc123",
        prevHash: null,
        domainHint: "wp",
      }),
      ev.entryWritten(initialEntryId, initialEntryId, "create"),
      ev.aliased("w1", "t1", initialEntryId, "abc123"),
    ]);

    // Verify the alias is established
    const regBefore = foldRegistry(readLedger(roots));
    const topicBefore = Array.from(regBefore.values()).find((t) =>
      t.aliases.some((a) => a.wolf === "w1" && a.denTopicId === "t1")
    );
    expect(topicBefore!.entries[0]).toBe(initialEntryId);

    // Step 2: Delete the entry file (simulate retire/split)
    unlinkSync(join(entries(), `${initialEntryId}.md`));
    expect(existsSync(join(entries(), `${initialEntryId}.md`))).toBe(false);

    // Step 3: Drop a new contribution from w1/t1
    drop("t1", "aaa789", "Updated content for this memory topic");

    // Step 4: Run sweep
    const result = await run([]);

    // Step 5: Assert the sweep succeeded
    expect(result.errors).toBe(0);
    expect(result.failures).toHaveLength(0);
    expect(result.parked).toHaveLength(0);
    expect(result.created).toBe(1);
    expect(result.merged).toBe(0);

    expect(notes.some((n) => n.includes("aliased entry kb-wp-ALIASED1 has no file"))).toBe(true);

    // Step 6: Assert a new entry was created (with a different ID)
    const entryFiles = require("fs").readdirSync(entries());
    expect(entryFiles).toHaveLength(1);
    const newEntryFile = entryFiles[0];
    expect(newEntryFile).not.toBe(`${initialEntryId}.md`);

    const newEntryId = newEntryFile.replace(".md", "");
    const newEntryContent = readFileSync(join(entries(), newEntryFile), "utf-8");
    // Entry content is LLM-generated, so just verify it's a valid entry
    expect(newEntryContent).toContain(`id: ${newEntryId}`);
    expect(newEntryContent).toContain("title:");
    expect(newEntryContent).toContain("domain: wp");

    // Step 7: Assert receipt points to the new entry
    const receiptFiles = require("fs").readdirSync(receipts());
    expect(receiptFiles.length).toBeGreaterThan(0);
    const receiptContent = readFileSync(join(receipts(), receiptFiles[0]), "utf-8");
    expect(receiptContent).toContain("outcome: create");
    expect(receiptContent).toContain(newEntryId);

    // Step 8: Assert the alias was re-pointed to the new entry
    const regAfter = foldRegistry(readLedger(roots));
    // Find the topic with the new entry ID
    const newTopic = regAfter.get(newEntryId);
    expect(newTopic).toBeDefined();
    // The new topic should have the alias
    const aliasInNewTopic = newTopic!.aliases.find(
      (a) => a.wolf === "w1" && a.denTopicId === "t1"
    );
    expect(aliasInNewTopic!.lastHash).toBe("aaa789");

    // Verify the new aliased event was recorded
    const ledger = readLedger(roots);
    const aliasedEvents = ledger.filter((e) => e.t === "aliased");
    expect(aliasedEvents).toHaveLength(2); // initial + new
    const latestAlias = aliasedEvents[aliasedEvents.length - 1];
    expect(latestAlias).toMatchObject({
      t: "aliased",
      wolf: "w1",
      denTopicId: "t1",
      canonicalId: newEntryId,
      hash: "aaa789",
    });
  });

  it("works correctly when alias target exists on disk (baseline)", async () => {
    // This test verifies the normal case: alias target exists and gets updated

    const existingEntryId = "kb-wp-EXISTS1";
    const initialContent = [
      "---",
      `id: ${existingEntryId}`,
      "section: sec-wp-bbbbbb",
      "title: Existing Topic",
      "---",
      "",
      "Original content.",
      "",
    ].join("\n");
    writeFileSync(join(entries(), `${existingEntryId}.md`), initialContent);

    // Establish alias
    appendLedger(roots, [
      ev.contribution({
        from: "w1",
        denTopicId: "t2",
        hash: "def456",
        prevHash: null,
        domainHint: "wp",
      }),
      ev.entryWritten(existingEntryId, existingEntryId, "create"),
      ev.aliased("w1", "t2", existingEntryId, "def456"),
    ]);

    // Drop new contribution from same wolf/topic
    drop("t2", "bcd321", "Updated content for existing entry");

    // Run sweep with the existing entry in vectors
    const result = await run([
      { entryId: existingEntryId, domain: "wp", vector: [0.5, 0.5, 0.0] },
    ]);

    // Should merge into existing entry
    expect(result.errors).toBe(0);
    expect(result.created).toBe(0);
    expect(result.merged).toBe(1);

    // Entry file should still be the same ID
    const entryFiles = require("fs").readdirSync(entries());
    expect(entryFiles).toContain(`${existingEntryId}.md`);

    // Verify receipt shows merge
    const receiptFiles = require("fs").readdirSync(receipts());
    const receiptContent = readFileSync(join(receipts(), receiptFiles[0]), "utf-8");
    expect(receiptContent).toContain("outcome: merge");
    expect(receiptContent).toContain(existingEntryId);
  });
  it("an identical alias re-send is rejected with no-new-claim: receipt written, file processed, no aliased event, no produce call", async () => {
    const id = "kb-wp-CLAIM01";
    writeFileSync(join(entries(), `${id}.md`), `---\nid: ${id}\nsection: sec-wp-bbbbbb\ntitle: Lint\n---\n\nLint content.\n`);
    appendLedger(roots, [ev.entryWritten(id, id, "create"), ev.aliased("w1", "t9", id, "h0")]);
    const vec = [{ entryId: id, domain: "wp", vector: [0.5, 0.5, 0.0] }];

    drop("t9", "aaa111", "react-hooks lint: 42 findings");
    expect((await run(vec)).merged).toBe(1); // no hashes recorded yet: merges, and records them
    const produces = () => (engine.call as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[0] === "produce").length;
    const before = { produce: produces(), aliased: readLedger(roots).filter((e) => e.t === "aliased").length };

    drop("t9", "bbb222", "React-hooks  lint: 42 findings");
    const r = await run(vec);
    expect(r).toMatchObject({ merged: 0, created: 0, rejected: 1, errors: 0 });
    expect(produces()).toBe(before.produce);
    expect(readLedger(roots).filter((e) => e.t === "aliased")).toHaveLength(before.aliased);
    expect(readLedger(roots).some((e) => e.t === "decision" && (e as { reason?: string }).reason === "no-new-claim")).toBe(true);
    expect(existsSync(join(inbox(), "_processed", "t9-bbb222.md"))).toBe(true);
    expect(existsSync(join(inbox(), "t9-bbb222.md"))).toBe(false);
    const receipt = require("fs").readdirSync(receipts()).map((f: string) => readFileSync(join(receipts(), f), "utf-8")).find((t: string) => t.includes("no-new-claim"));
    expect(receipt).toContain("outcome: reject");
  });

  it("a den topic re-pointed from a graduated entry to a live one merges into the later one", async () => {
    const grad = "kb-wp-GRAD001";
    const live = "kb-wp-LIVE001";
    writeFileSync(join(entries(), `${grad}.md`), `---\nid: ${grad}\nsection: sec-wp-bbbbbb\ntitle: Graduated\nproperties:\n  graduation-commits: "f32e6c0"\n---\n\nRecord.\n`);
    writeFileSync(join(entries(), `${live}.md`), `---\nid: ${live}\nsection: sec-wp-bbbbbb\ntitle: Live\n---\n\nLive content.\n`);
    appendLedger(roots, [
      ev.entryWritten(grad, grad, "create"),
      ev.aliased("w1", "t3", grad, "h1"),
      ev.entryWritten(live, live, "create"),
      ev.aliased("w1", "t3", live, "h2"),
    ]);
    // Fold: the alias lives only on the latest topic.
    const reg = foldRegistry(readLedger(roots));
    expect(reg.get(grad)!.aliases).toEqual([]);
    expect(reg.get(live)!.aliases).toHaveLength(1);

    drop("t3", "a1b2c5", "More about the live topic");
    const result = await run([{ entryId: live, domain: "wp", vector: [0.5, 0.5, 0.0] }]);
    expect(result).toMatchObject({ errors: 0, created: 0, merged: 1 });
    expect(notes.some((n) => n.includes("is graduated"))).toBe(false);
    expect(readFileSync(join(entries(), `${live}.md`), "utf-8")).toContain("Some detail about this topic");
  });
});

describe("aliasClaim (claim-level dedupe on the alias route)", () => {
  const c = (body: string) => ({ from: "alpha", denTopicId: "topic-lint", body });
  const P42 = "React-hooks lint:  42 findings across 7 files.";
  const P29 = "react-hooks lint: 29 findings across 3 files.";

  it("skips a paragraph identical to the last merged one, after lowercase and whitespace collapse", () => {
    const reg = foldRegistry([ev.aliased("alpha", "topic-lint", "canon-1", "h1", claimHashes(P42))]);
    expect(aliasClaim(reg, c("react-hooks lint: 42 findings\nacross 7 files."))).toBe("skip");
  });

  it("merges once in place when only the digits differ (42 vs 29 findings)", () => {
    const reg = foldRegistry([ev.aliased("alpha", "topic-lint", "canon-1", "h1", claimHashes(P42))]);
    expect(aliasClaim(reg, c(P29))).toBe("update-in-place");
  });

  it("a third send identical to the second is skipped (the second body is the new baseline)", () => {
    const reg = foldRegistry([
      ev.aliased("alpha", "topic-lint", "canon-1", "h1", claimHashes(P42)),
      ev.aliased("alpha", "topic-lint", "canon-1", "h2", claimHashes(P29)),
    ]);
    expect(aliasClaim(reg, c(P29))).toBe("skip");
  });

  it("merges a different claim, and an alias record without lastBody", () => {
    const withBody = foldRegistry([ev.aliased("alpha", "topic-lint", "canon-1", "h1", claimHashes(P42))]);
    expect(aliasClaim(withBody, c("Lint is now enforced in CI on every pull request."))).toBe("merge");
    const old = foldRegistry([ev.aliased("alpha", "topic-lint", "canon-1", "h1")]);
    expect(aliasClaim(old, c(P42))).toBe("merge");
  });
});
