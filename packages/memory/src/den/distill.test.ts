import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { LlmInfraError, type Engine } from "@wolfpack/engine";
import { contentHash, type KbRoots } from "@wolfpack/kb-core";
import {
  promoteTopics,
  subscribedDomain,
  envDomains,
  resetNoDomainsWarning,
  distillTopic,
  existingFor,
  readDistillRecord,
  DistillOutputSchema,
  type PromoteTopic,
} from "./distill.js";
import { drainInbox } from "@wolfpack/kb-curate/librarian";
import { kbFor, memoryKb } from "../testing/kb.js";
import { writeDenTopic, readDenTopics } from "./den.js";
import { denTopicStates, isAbsorbed } from "./den-reconcile.js";

const WOLF = "w1";
let root: string;
let roots: KbRoots;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "distill-"));
  roots = { kbBase: join(root, "kb"), opsRoot: join(root, "ops"), denLocal: join(root, "den", "kb") };
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetNoDomainsWarning();
  rmSync(root, { recursive: true, force: true });
});

const topic = (id: string, body: string, extra: Partial<PromoteTopic> = {}): PromoteTopic => ({
  id,
  title: id,
  summary: "s",
  body,
  change: "create",
  ...extra,
});
const clean = { slug: "main", title: "Sweep performance", summary: "How the sweep budgets its time.", body: "## Design\nOne item per run." };
const engineOf = (...answers: unknown[]) => {
  const call = vi.fn(async (_s: string, schema: { parse: (v: unknown) => unknown }) => schema.parse(answers.shift() ?? { contributions: [clean] }));
  return { call, engine: { call } as unknown as Engine };
};
const inbox = () => (existsSync(join(roots.opsRoot, "inbox", WOLF)) ? readdirSync(join(roots.opsRoot, "inbox", WOLF)) : []);
const opts = (engine: Engine, extra = {}) => ({ engine, kb: kbFor(roots), roots, wolf: WOLF, defaultDomain: "wolfpack", today: "2026-10-22", ...extra });

describe("DistillOutputSchema", () => {
  it("treats a null target as absent (models say 'no existing entry' as null)", () => {
    const base = { slug: "x", title: "Title x", summary: "s", body: "# Title x\n\nb" };
    const out = DistillOutputSchema.parse({ contributions: [{ ...base, target: null }, { ...base, target: "kb-a" }, base] });
    expect(out.contributions.map((c) => c.target)).toEqual([undefined, "kb-a", undefined]);
  });
});

describe("distillTopic", () => {
  it("retries once with the findings, then strips; clean second answer is emitted", async () => {
    const { call, engine } = engineOf({ contributions: [{ ...clean, body: "## Design\nFixed in the sweep. 682 tests passed." }] }, { contributions: [clean] });
    const r = await distillTopic(engine, { id: "t", title: "T", summary: "s", body: "raw", domain: "wolfpack", date: "2026-10-22" }, kbFor(roots));
    expect(call).toHaveBeenCalledTimes(2);
    expect((call.mock.calls[1] as any)[2].prompt).toContain("test-count");
    expect(r.retried).toBe(true);
    expect(r.heldCodes).toEqual([]);
    expect(r.outputs[0].body).toBe("# Sweep performance\n\n## Design\nOne item per run.\n");
  });

  it("scrubs commit hashes to 'a commit' before the lint, so hashes alone never cost a retry or a hold", async () => {
    const hashy = {
      contributions: [
        {
          ...clean,
          summary: "Fixed by (ee17088).",
          body: "## Design\nCommit ee17088 landed after 1a2b3c4d5e. Keep deadbeef as a word-like token? No: fixed in `9f8e7d6`.",
        },
      ],
    };
    const { call, engine } = engineOf(hashy);
    const r = await distillTopic(engine, { id: "t", title: "T", summary: "s", body: "raw", domain: "wolfpack", date: "2026-10-22" }, kbFor(roots));
    expect(call).toHaveBeenCalledTimes(1);
    expect(r.retried).toBe(false);
    expect(r.heldCodes).toEqual([]);
    expect(r.outputs[0].body).toContain("Commit a commit landed after a commit.");
    expect(r.outputs[0].body).not.toMatch(/ee17088|1a2b3c4d5e|9f8e7d6/);
    expect(r.outputs[0].summary).toBe("Fixed by (a commit).");
  });

  it("scrubs deploy-status wording before the lint, so it never costs a retry or a hold", async () => {
    const wordy = { contributions: [{ ...clean, body: "## Design\nShipped: one item per run (shipped)." }] };
    const { call, engine } = engineOf(wordy);
    const r = await distillTopic(engine, { id: "t", title: "T", summary: "s", body: "raw", domain: "wolfpack", date: "2026-10-22" }, kbFor(roots));
    expect(call).toHaveBeenCalledTimes(1);
    expect(r.heldCodes).toEqual([]);
    expect(r.outputs[0].body).toContain("One item per run.");
  });

  const statusRow = "| Status | deployed to the VPS |";
  const withRow = { contributions: [{ ...clean, body: `## Design\nOne item per run.\n\n| Field | Value |\n|---|---|\n${statusRow}\n| Budget | 40s |` }] };
  const plainInput = { id: "t", title: "T", summary: "s", body: "raw", domain: "wolfpack", date: "2026-10-22" };

  it("names the offending deploy-status lines in two corrective retries, then drops the lines the writer keeps", async () => {
    const { call, engine } = engineOf(withRow, withRow, withRow);
    const r = await distillTopic(engine, plainInput, kbFor(roots));
    expect(call).toHaveBeenCalledTimes(3);
    expect((call.mock.calls[1] as any)[2].prompt).toContain(statusRow);
    expect((call.mock.calls[2] as any)[2].prompt).toContain(statusRow);
    expect(r.heldCodes).toEqual([]);
    expect(r.outputs[0].body).not.toContain("deployed");
    expect(r.outputs[0].body).toContain("| Budget | 40s |");
    expect(r.outputs[0].body).toContain("One item per run.");
  });

  it("a second corrective retry that comes back clean is emitted as written", async () => {
    const { call, engine } = engineOf(withRow, withRow, { contributions: [clean] });
    const r = await distillTopic(engine, plainInput, kbFor(roots));
    expect(call).toHaveBeenCalledTimes(3);
    expect(r.outputs[0].body).toBe("# Sweep performance\n\n## Design\nOne item per run.\n");
  });

  it("warns with the dropped deploy-status lines so the owner has an audit trail", async () => {
    const { engine } = engineOf(withRow, withRow, withRow);
    const r = await distillTopic(engine, plainInput, kbFor(roots));
    expect(r.warnings).toContain(`dropped 1 deploy-status line(s): "${statusRow}"`);
  });

  it("reports hard findings still present after the retry", async () => {
    const bad = { contributions: [{ ...clean, body: "## Design\nAll 120 tests pass. Task AbC1234." }] };
    const r = await distillTopic(
      engineOf(bad, bad).engine,
      { id: "t", title: "T", summary: "s", body: "raw", domain: "wolfpack", date: "2026-10-22" },
      kbFor(roots),
    );
    expect(r.heldCodes.sort()).toEqual(["test-count", "work-id"]);
  });

  it("splits: the first keeps the topic id, extras get <id>~<slug>; slugs are fed back", async () => {
    const two = {
      contributions: [clean, { slug: "Telegram Reliability!", title: "Telegram reliability", summary: "Bot reconnects.", body: "## Design\nBackoff." }],
    };
    const { call, engine } = engineOf(two);
    const r = await distillTopic(
      engine,
      { id: "t", title: "T", summary: "s", body: "raw", domain: "wolfpack", date: "2026-10-22", previous: [{ slug: "main", title: "Sweep performance" }] },
      kbFor(roots),
    );
    expect(r.outputs.map((o) => o.id)).toEqual(["t", "t~telegram-reliability"]);
    expect((call.mock.calls[0] as any)[2].prompt).toContain("- main: Sweep performance");
  });
});

describe("distillTopic: standing feature graduation", () => {
  const grad = { workId: "work-wp-FEAT001", initiativeTopicId: "work-wp-INITI01", initiativeTitle: "Area", standingFeature: { title: "Period one" } };
  const base = { id: "work-wp-FEAT001", title: "Period one", summary: "s", body: "GRADUATION OF feature: Period one", domain: "wolfpack", date: "2026-10-22" };
  const feature = { slug: "feature", feature: true, title: "Model's own title", summary: "This period did things.", body: "short" };
  const initiative = {
    slug: "initiative",
    initiative: true,
    title: "Area",
    summary: "Live.",
    body: "## Scope\n\nx\n\n## History\n\n- 2026-10-22: added (work-wp-FEAT001)",
  };
  const subject = {
    slug: "rule",
    title: "A lasting rule",
    summary: "How X works.",
    body: "## Rule\n\nAlways.\n\n## History\n\n- 2026-10-22: chose X (work-wp-FEAT001)",
  };

  it("the feature output takes the item's id and the forced title; only the initiative and subjects get other ids", async () => {
    const { call, engine } = engineOf({ contributions: [subject, feature, initiative] });
    const r = await distillTopic(engine, { ...base, graduation: grad }, kbFor(roots));
    expect((call.mock.calls[0] as any)[2].system).toContain("STANDING FEATURE");
    expect(call).toHaveBeenCalledTimes(1);
    expect(r.outputs.map((o) => [o.id, o.title, !!o.feature, !!o.initiative])).toEqual([
      ["work-wp-FEAT001~rule", "A lasting rule", false, false],
      ["work-wp-FEAT001", "Period one", true, false],
      ["work-wp-INITI01", "Area", false, true],
    ]);
    expect(r.outputs[1].summary).toBe("This period did things.");
  });

  it("the feature needs no History line (no warning); a subject without one still warns", async () => {
    const noHistory = { ...subject, body: "## Rule\n\nAlways." };
    const r = await distillTopic(engineOf({ contributions: [feature, initiative, noHistory] }).engine, { ...base, graduation: grad }, kbFor(roots));
    expect(r.warnings).toEqual([`"A lasting rule" has no History line citing the work`]);
  });

  it("a missing feature contribution is asked for once (retry), by slug or flag", async () => {
    const { call, engine } = engineOf({ contributions: [initiative] }, { contributions: [initiative, feature] });
    const r = await distillTopic(engine, { ...base, graduation: grad }, kbFor(roots));
    expect(call).toHaveBeenCalledTimes(2);
    expect((call.mock.calls[1] as any)[2].prompt).toContain("the FEATURE contribution is missing");
    expect(r.retried).toBe(true);
    expect(r.outputs.some((o) => o.feature)).toBe(true);
    // recognised by slug alone
    const bySlug = await distillTopic(
      engineOf({ contributions: [{ ...feature, feature: undefined }, initiative] }).engine,
      { ...base, graduation: grad },
      kbFor(roots),
    );
    expect(bySlug.outputs.find((o) => o.id === "work-wp-FEAT001")?.feature).toBe(true);
  });

  it("still missing after the retry: a warning, no further call", async () => {
    const { call, engine } = engineOf({ contributions: [initiative] });
    const r = await distillTopic(engine, { ...base, graduation: grad }, kbFor(roots));
    expect(call).toHaveBeenCalledTimes(2);
    expect(r.warnings).toContain("no summary of the feature was produced");
  });

  it("zero subject contributions is fine; Totals are not demanded of the model's text", async () => {
    const r = await distillTopic(
      engineOf({ contributions: [feature, initiative] }).engine,
      { ...base, graduation: { ...grad, totals: [{ key: "N", value: "3" }] } },
      kbFor(roots),
    );
    expect(r.missingTotals).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.retried).toBe(false);
  });

  it("an ordinary graduation or plain topic never sees a feature flag", async () => {
    const plain = await distillTopic(
      engineOf({ contributions: [{ ...clean, feature: true }] }).engine,
      { id: "t", title: "T", summary: "s", body: "raw", domain: "wolfpack", date: "2026-10-22" },
      kbFor(roots),
    );
    expect(plain.outputs[0].feature).toBeUndefined();
    const ordinary = await distillTopic(
      engineOf({ contributions: [subject, initiative] }).engine,
      { ...base, graduation: { ...grad, standingFeature: undefined } },
      kbFor(roots),
    );
    expect(ordinary.outputs.map((o) => o.id)).toEqual(["work-wp-FEAT001", "work-wp-INITI01"]);
  });
});

describe("promoteTopics domain mapping (work-wolfpack-0BdguCL)", () => {
  const hintOf = () => /domain_hint: (\S+)/.exec(readFileSync(join(roots.opsRoot, "inbox", WOLF, inbox()[0]), "utf8"))![1];
  const run = async (domain: string | undefined, extra = {}) => {
    await promoteTopics([topic("t", "body about things", { domain })], opts(engineOf().engine, extra));
    return hintOf();
  };

  it("maps a non-subscribed tag to the default domain when subscribed", async () => {
    expect(await run("fitness", { allowedDomains: ["personal", "wolfpack"] })).toBe("wolfpack");
  });
  it("maps to the first subscribed domain when the default is not subscribed", async () => {
    expect(await run("fitness", { allowedDomains: ["personal"] })).toBe("personal");
  });
  it("keeps a subscribed domain", async () => {
    expect(await run("personal", { allowedDomains: ["personal", "wolfpack"] })).toBe("personal");
  });
  it("fails closed to the default domain when no domains are known", async () => {
    vi.stubEnv("WOLF_DOMAINS", "");
    expect(await run("fitness")).toBe("wolfpack");
  });
  it("treats an empty allowedDomains like none", async () => {
    vi.stubEnv("WOLF_DOMAINS", "");
    expect(await run("fitness", { allowedDomains: [] })).toBe("wolfpack");
  });
  it("falls back to WOLF_DOMAINS when allowedDomains is omitted", async () => {
    vi.stubEnv("WOLF_DOMAINS", "personal,acme");
    expect(await run("fitness")).toBe("personal");
  });
  it("a wrong WOLF_DOMAINS never overrides an explicit allowedDomains", async () => {
    vi.stubEnv("WOLF_DOMAINS", "acme");
    expect(await run("fitness", { allowedDomains: ["personal"] })).toBe("personal");
  });
  it("an explicit env wins over process.env when allowedDomains is omitted", async () => {
    vi.stubEnv("WOLF_DOMAINS", "acme");
    expect(await run("fitness", { env: { WOLF_DOMAINS: "personal" } })).toBe("personal");
  });
  it("the no-list warning goes through onProgress, once", async () => {
    vi.stubEnv("WOLF_DOMAINS", "");
    const lines: string[] = [];
    await run("a", { onProgress: (m: string) => lines.push(m) });
    expect(lines.filter((l) => l.includes("no subscribed domains known"))).toHaveLength(1);
  });
  it("subscribedDomain: no list fails closed to the default even for a real tag; an empty default passes the tag", () => {
    const warn = () => {};
    expect(subscribedDomain("personal", "wolfpack", [], warn)).toBe("wolfpack");
    expect(subscribedDomain("personal", "", undefined, warn)).toBe("personal");
    expect(envDomains({ WOLF_DOMAINS: " a , b ,," })).toEqual(["a", "b"]);
  });
  it("a topic with no domain and an unsubscribed default gets the first subscribed domain", async () => {
    expect(await run(undefined, { allowedDomains: ["acme", "personal"] })).toBe("acme");
  });
  it("default differs from the allowed list: tag and default both unsubscribed -> first allowed", async () => {
    expect(await run("memory", { defaultDomain: "tooling", allowedDomains: ["personal"] })).toBe("personal");
  });
});

describe("promoteTopics", () => {
  it("emits the distilled body (not the raw one) and records the raw body", async () => {
    const raw = "# Raw\n\nCommit dd44478 fixed it. 682 tests pass.";
    const { engine } = engineOf();
    const stats = await promoteTopics([topic("sweep", raw)], opts(engine));
    expect(stats).toMatchObject({ distilled: 1, split: 0, held: 0, emitted: 1 });
    const file = readFileSync(join(roots.opsRoot, "inbox", WOLF, inbox()[0]), "utf8");
    expect(file).toContain("# Sweep performance");
    expect(file).not.toContain("dd44478");
    expect(readDistillRecord(roots, "sweep")).toMatchObject({ rawBody: raw, slugs: [{ slug: "main", title: "Sweep performance" }] });
  });

  it("an unchanged raw topic costs no LLM call; a changed one re-distills with the same slugs", async () => {
    const { call, engine } = engineOf();
    await promoteTopics([topic("sweep", "first body about the sweep and its budget")], opts(engine));
    const again = await promoteTopics([topic("sweep", "first body about the sweep and its budget.")], opts(engine));
    expect(again).toMatchObject({ trivialSkipped: 1, distilled: 0 });
    expect(call).toHaveBeenCalledTimes(1);
    await promoteTopics([topic("sweep", "completely different body now")], opts(engine));
    expect(call).toHaveBeenCalledTimes(2);
    expect((call.mock.calls[1] as any)[2].prompt).toContain("- main: Sweep performance");
  });

  it("a legacy topic (raw emitted, no record) is skipped when unchanged", async () => {
    mkdirSync(join(roots.denLocal, "emitted-bodies"), { recursive: true });
    writeFileSync(join(roots.denLocal, "emitted-bodies", "old.md"), "same raw body here");
    const { call, engine } = engineOf();
    const stats = await promoteTopics([topic("old", "same raw body here")], opts(engine));
    expect(stats.trivialSkipped).toBe(1);
    expect(call).not.toHaveBeenCalled();
  });

  it("emits a split under stable ids and counts it", async () => {
    const two = { contributions: [clean, { slug: "second", title: "Second subject", summary: "Another.", body: "## X\ny" }] };
    const { engine } = engineOf(two);
    const stats = await promoteTopics([topic("t", "raw")], opts(engine));
    expect(stats).toMatchObject({ distilled: 1, split: 1, emitted: 2 });
    expect(
      inbox()
        .map((f) => f.split("-")[0])
        .sort(),
    ).toEqual(["t", "t~second"]);
  });

  it("holds a topic whose distilled text still has junk, calls onHold, emits nothing, and does not retry unchanged", async () => {
    const bad = { contributions: [{ ...clean, body: "## Design\nAll 120 tests pass." }] };
    const { call, engine } = engineOf(bad, bad);
    const onHold = vi.fn();
    const stats = await promoteTopics([topic("t", "raw body one")], opts(engine, { onHold }));
    expect(stats).toMatchObject({ held: 1, emitted: 0 });
    expect(onHold).toHaveBeenCalledWith(expect.objectContaining({ id: "t" }), "distill: test-count");
    expect(inbox()).toEqual([]);
    expect(call).toHaveBeenCalledTimes(2);
    const again = await promoteTopics([topic("t", "raw body one")], opts(engine));
    expect(again.trivialSkipped).toBe(1);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it("an infra failure keeps the topic pending (nothing recorded), the next promote retries", async () => {
    const call = vi
      .fn()
      .mockRejectedValueOnce(new LlmInfraError("usage limit"))
      .mockImplementation(async (_s: string, schema: any) => schema.parse({ contributions: [clean] }));
    const engine = { call } as unknown as Engine;
    const progress: string[] = [];
    const first = await promoteTopics([topic("t", "raw body")], opts(engine, { onProgress: (m: string) => progress.push(m) }));
    expect(first).toMatchObject({ pending: 1, emitted: 0 });
    expect(progress.some((m) => m.includes("distill unavailable, topic stays pending: t"))).toBe(true);
    expect(readDistillRecord(roots, "t")).toBeNull();
    const second = await promoteTopics([topic("t", "raw body")], opts(engine));
    expect(second).toMatchObject({ distilled: 1, emitted: 1 });
  });

  it("force reuses stored outputs for an unchanged topic (resend-all) without an LLM call", async () => {
    const { call, engine } = engineOf();
    await promoteTopics([topic("t", "raw body")], opts(engine));
    rmSync(join(roots.opsRoot, "inbox"), { recursive: true });
    // emitted.json still records the body: force must re-send it anyway.
    const r = await promoteTopics([topic("t", "raw body")], opts(engine, { force: true }));
    expect(r).toMatchObject({ distilled: 0, emitted: 1 });
    expect(inbox()).toHaveLength(1);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("without force an unchanged topic is still not re-sent", async () => {
    const { engine } = engineOf();
    await promoteTopics([topic("t", "raw body")], opts(engine));
    rmSync(join(roots.opsRoot, "inbox"), { recursive: true });
    const r = await promoteTopics([topic("t", "raw body")], opts(engine));
    expect(r.emitted).toBe(0);
    expect(inbox()).toHaveLength(0);
  });
});

describe("reconcile with distilled contributions", () => {
  const receipt = (id: string, body: string, outcome = "create", detail = "kb-wolfpack-AAAAAAA", untrimmed = false) => {
    const dir = join(roots.opsRoot, "receipts", WOLF);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, `${id}-${contentHash(untrimmed ? body : body.trim()).slice(7, 17)}.md`),
      `---\nfrom: ${WOLF}\nden_topic_id: ${id}\noutcome: ${outcome}\nprocessed: 2026-10-22 10:00\n---\n\n${detail}\n`,
    );
  };

  it("a topic is absorbed only when every distilled contribution has a receipt", async () => {
    const den = join(root, "den");
    writeDenTopic(den, { id: "t", title: "t", summary: "s", updated: "2026-10-22 10:00", body: "raw body of the topic" });
    const two = { contributions: [clean, { slug: "second", title: "Second subject", summary: "Another.", body: "## X\ny" }] };
    await promoteTopics(
      readDenTopics(den).map((t) => topic(t.id, t.body)),
      opts(engineOf(two).engine),
    );
    const rec = readDistillRecord(roots, "t")!;
    expect(denTopicStates(den, roots, WOLF)[0].status.kind).toBe("awaiting-sweep");
    receipt(rec.outputs[0].id, rec.outputs[0].body);
    expect(denTopicStates(den, roots, WOLF)[0].status.kind).toBe("awaiting-sweep");
    expect(isAbsorbed(roots, WOLF, "t", "raw body of the topic")).toBe(false);
    receipt(rec.outputs[1].id, rec.outputs[1].body, "merge");
    expect(denTopicStates(den, roots, WOLF)[0].status).toMatchObject({ kind: "absorbed", entryId: "kb-wolfpack-AAAAAAA" });
    expect(isAbsorbed(roots, WOLF, "t", "raw body of the topic")).toBe(true);
  });

  it("a legacy receipt named from the untrimmed body (ending in a newline) still counts as absorbed", async () => {
    const den = join(root, "den");
    writeDenTopic(den, { id: "t", title: "t", summary: "s", updated: "2026-10-22 10:00", body: "raw body of the topic" });
    await promoteTopics(
      readDenTopics(den).map((t) => topic(t.id, t.body)),
      opts(engineOf({ contributions: [clean] }).engine),
    );
    const rec = readDistillRecord(roots, "t")!;
    const legacy = rec.outputs[0].body.endsWith("\n") ? rec.outputs[0].body : `${rec.outputs[0].body}\n`;
    expect(contentHash(legacy)).not.toBe(contentHash(legacy.trim()));
    receipt(rec.outputs[0].id, legacy, "create", "kb-wolfpack-AAAAAAA", true);
    expect(denTopicStates(den, roots, WOLF)[0].status.kind).toBe("absorbed");
    expect(isAbsorbed(roots, WOLF, "t", "raw body of the topic")).toBe(true);
  });

  it("a held topic reports held", async () => {
    const den = join(root, "den");
    writeDenTopic(den, { id: "t", title: "t", summary: "s", updated: "2026-10-22 10:00", body: "raw body" });
    const bad = { contributions: [{ ...clean, body: "## Design\nTask AbC1234." }] };
    await promoteTopics([topic("t", "raw body")], opts(engineOf(bad, bad).engine));
    expect(denTopicStates(den, roots, WOLF)[0].status).toMatchObject({ kind: "held" });
  });

  it("a held topic's reason names the matched token, so the forced rewrite knows what to remove", async () => {
    const den = join(root, "den");
    writeDenTopic(den, { id: "t", title: "t", summary: "s", updated: "2026-10-22 10:00", body: "raw body" });
    const bad = { contributions: [{ ...clean, body: "## Design\nTask AbC1234." }] };
    await promoteTopics([topic("t", "raw body")], opts(engineOf(bad, bad).engine));
    const status = denTopicStates(den, roots, WOLF)[0].status;
    expect(status).toMatchObject({ kind: "held", reason: expect.stringContaining("work-id") });
    expect((status as { reason: string }).reason).toContain("AbC1234");
  });
});

describe("distill sees the nearest existing entries", () => {
  const index = (rows: string[]) => {
    mkdirSync(join(roots.kbBase, "domains", "wolfpack", "entries"), { recursive: true });
    writeFileSync(join(roots.kbBase, "domains", "wolfpack", "INDEX.md"), `# wolfpack — knowledge index\n\n${rows.length} entries.\n\n${rows.join("\n")}\n`);
  };
  const SWEEP =
    "- [[kb-wolfpack-AbC1234|KB sweep system (shared tick, resilience, hardening)]] — How the KB sweep ticks, budgets each item and recovers from outages.";
  const OTHER = "- [[kb-wolfpack-ZzZ9999|Dashboard Work View]] — The agent serves a dashboard of the work graph.";

  it("lists them in the prompt and keeps only offered targets", async () => {
    index([SWEEP, OTHER]);
    const { call, engine } = engineOf({
      contributions: [
        { ...clean, title: "KB sweep system (shared tick, resilience, hardening)", target: "kb-wolfpack-AbC1234" },
        { slug: "other", title: "Another subject", summary: "x.", body: "## Design\nY.", target: "kb-wolfpack-NotOffered" },
      ],
    });
    const existing = await existingFor(kbFor(roots), "wolfpack", {
      title: "Sweep resilience",
      summary: "The KB sweep recovers from outages and budgets each item.",
    });
    expect(existing[0].id).toBe("kb-wolfpack-AbC1234");
    const r = await distillTopic(engine, { id: "t", title: "T", summary: "s", body: "raw", domain: "wolfpack", date: "2026-10-22", existing }, kbFor(roots));
    const prompt = (call.mock.calls[0] as any)[2].prompt as string;
    expect(prompt).toContain("EXISTING ENTRIES (id: title — summary):");
    expect(prompt).toContain("- kb-wolfpack-AbC1234: KB sweep system (shared tick, resilience, hardening) — How the KB sweep ticks");
    expect(r.outputs.map((o) => o.target)).toEqual(["kb-wolfpack-AbC1234", undefined]);
  });

  it("asks the hub first and offers its hits; with the hub unreachable it offers the mirror's", async () => {
    index([SWEEP, OTHER]);
    const sent: unknown[] = [];
    const hubHit = { id: "kb-wolfpack-Hub0001", workspace: "wolfpack", title: "Hub ranked", summary: "By vectors.", score: 0.9 };
    const up = (async (_u: unknown, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return Response.json({ hits: [hubHit], source: "hub" });
    }) as unknown as typeof fetch;
    const input = { title: "Sweep resilience", summary: "The KB sweep recovers from outages and budgets each item." };
    expect(await existingFor(kbFor(roots, { baseUrl: "http://hub", fetch: up }), "wolfpack", input)).toEqual([
      { id: "kb-wolfpack-Hub0001", title: "Hub ranked", summary: "By vectors." },
    ]);
    expect(sent[0]).toMatchObject({ workspace: "wolfpack", limit: 6, excludeAnchored: true });
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const viaMirror = await existingFor(kbFor(roots, { baseUrl: "http://hub", fetch: down }), "wolfpack", input);
    expect(viaMirror[0].id).toBe("kb-wolfpack-AbC1234");
  });

  it("an anchored (initiative) entry is never offered", async () => {
    index([SWEEP]);
    writeFileSync(
      join(roots.kbBase, "domains", "wolfpack", "entries", "kb-wolfpack-AbC1234.md"),
      "---\nid: kb-wolfpack-AbC1234\nanchor: work-wolfpack-AbC1234\n---\n\nbody\n",
    );
    expect(await existingFor(kbFor(roots), "wolfpack", { title: "KB sweep", summary: "sweep" })).toEqual([]);
  });

  it("promote emits the target hint into the inbox contribution; no mirror means none offered", async () => {
    index([SWEEP]);
    const { engine } = engineOf({ contributions: [{ ...clean, target: "kb-wolfpack-AbC1234" }] });
    await promoteTopics(
      [topic("t", "The KB sweep ticks and budgets each item; resilience hardening.", { title: "KB sweep resilience", summary: "sweep tick" })],
      opts(engine),
    );
    const f = inbox()[0];
    expect(readFileSync(join(roots.opsRoot, "inbox", WOLF, f), "utf-8")).toContain("target: kb-wolfpack-AbC1234");
    rmSync(join(roots.kbBase), { recursive: true, force: true });
    expect(await existingFor(kbFor(roots), "wolfpack", { title: "x", summary: "y" })).toEqual([]);
  });
});

describe("re-promote of an absorbed topic", () => {
  const lines = (n: number, edit?: [number, string]) =>
    Array.from({ length: n }, (_, i) => (edit && edit[0] === i ? edit[1] : `Fact number ${i} about how the sweep budgets one item per run.`)).join("\n");
  const v1 = { ...clean, body: `## Design\n${lines(40)}` };
  const v2 = { ...clean, body: `## Design\n${lines(40, [20, "Fact number 20 now says the budget is two items per run."])}` };
  const receipt = (id: string, body: string, target: string) => {
    const dir = join(roots.opsRoot, "receipts", WOLF);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, `${id}-${contentHash(body.trim()).slice(7, 17)}.md`),
      `---\nfrom: ${WOLF}\nden_topic_id: ${id}\noutcome: merge\nprocessed: 2026-10-22 10:00\nrouting: ${JSON.stringify({ targets: [target] })}\n---\n\n${target}\n`,
    );
  };
  const first = async () => {
    await promoteTopics([topic("t", "raw v1")], opts(engineOf({ contributions: [v1] }).engine));
    const rec = readDistillRecord(roots, "t")!;
    receipt("t", rec.outputs[0].body, "kb-wolfpack-AAAAAAA");
    for (const f of inbox()) rmSync(join(roots.opsRoot, "inbox", WOLF, f)); // the sweep drained it
    return rec;
  };

  it("sends only the changed lines, as an update of the entry the receipt names", async () => {
    const rec = await first();
    await promoteTopics([topic("t", "raw v2")], opts(engineOf({ contributions: [v2] }).engine));
    const [c] = drainInbox(roots);
    expect(c.change).toBe("update");
    expect(c.baseHash).toBe(contentHash(rec.outputs[0].body.trim()));
    expect(c.targets).toEqual(["kb-wolfpack-AAAAAAA"]);
    expect(c.body).toContain("+Fact number 20 now says the budget is two items per run.");
    expect(c.body).toContain("-Fact number 20 about how the sweep budgets one item per run.");
    expect(c.body).not.toContain("Fact number 0 ");
    expect(c.body.length).toBeLessThan(rec.outputs[0].body.length / 2);
    // The dedupe key is the hash of the new FULL body.
    expect(c.contentHash).toBe(contentHash(readDistillRecord(roots, "t")!.outputs[0].body.trim()));
  });

  it("sends the whole body when there is no snapshot of what was sent before", async () => {
    await first();
    rmSync(join(roots.denLocal, "distill", "t.json"));
    await promoteTopics([topic("t", "raw v2")], opts(engineOf({ contributions: [v2] }).engine));
    const [c] = drainInbox(roots);
    expect(c.change).toBe("create");
    expect(c.body).toContain("Fact number 0 ");
  });
});

describe("promoteTopics through an in-memory KbPort (work-wolfpack-cSPdXPX)", () => {
  it("distills and submits end to end with no KB on disk", async () => {
    const kb = memoryKb({ nearest: [{ id: "kb-wolfpack-AbC1234", title: "Sweep", summary: "How it runs." }] });
    const { call, engine } = engineOf();
    const stats = await promoteTopics([topic("t", "raw body")], { ...opts(engine), kb });
    expect(stats.emitted).toBe(1);
    expect(kb.submitted).toHaveLength(1);
    expect(kb.submitted[0]).toMatchObject({ denTopicId: "t", change: "create", domainHint: "wolfpack", summary: clean.summary });
    expect(kb.submitted[0].body).toContain("One item per run.");
    // distill was shown the port's nearest entry
    expect((call.mock.calls[0] as any)[2].prompt).toContain("- kb-wolfpack-AbC1234: Sweep");
    expect(existsSync(roots.opsRoot)).toBe(false);
  });

  it("still submits when nearest throws", async () => {
    const kb = memoryKb({
      nearest: async () => {
        throw new Error("hub and mirror both down");
      },
    });
    const stats = await promoteTopics([topic("t", "raw body")], { ...opts(engineOf().engine), kb });
    expect(stats.emitted).toBe(1);
    expect(kb.submitted.map((s) => s.denTopicId)).toEqual(["t"]);
  });
});
