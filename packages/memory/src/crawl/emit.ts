/**
 * emit — release a reviewed run's staged topics (+ history) to the librarian
 * inbox as scribe contributions (spec §10). This is the irreversible, shared-
 * blast-radius step, kept SEPARATE from `run` on purpose: you review the actual
 * generated knowledge first, then release it. Deterministic (no LLM) and
 * idempotent (emitDelta hash-dedups).
 *
 *   --dry-run : render the exact contribution files to <sink>/inbox/ instead of
 *               the real KB_OPS inbox, so you can see precisely what the librarian gets.
 *
 * Note: the inbox is NOT the KB. The librarian's sweep still routes/guards/produces
 * before anything is committed. This step just hands contributions to that lane.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { wolvesRoot } from "@wolfpack/protocol/runtime-home";
import { secretFindings, type KbRoots } from "@wolfpack/kb-core";
import type { KbPort, SubmitInput, SubmitReceipt } from "../kb-port/kb-port.js";
import { CRAWL } from "@wolfpack/engine";
import { readPlan } from "./plan.js";
import { entryRef } from "./hub.js";
import { discoverSources } from "./discover.js";
import { resolveDates, isGitRepo } from "./dates.js";
import {
  computeTemporal,
  renderDecisions,
  type CrawlTopic,
} from "./consolidate.js";
import type { JourneyResult } from "./journey.js";
import { createSink } from "./sink.js";
import type { DatedFile } from "./schemas.js";

export interface EmitCrawlOptions {
  /** The one door to the KB (decision 0084): every contribution is filed through `kb.submit`; the machine outbox delivers it. */
  kb: KbPort;
  /** Render to <sink>/inbox/ instead of the real KB_OPS inbox. */
  dryRun?: boolean;
  /**
   * The wolf these contributions are attributed to — defaults to the RUNNING
   * wolf (WOLF_NAME) so they ride that wolf's existing synced inbox lane to
   * The librarian. "scribe" is a ROLE (origin: crawl), not a separate identity, so any
   * wolf can crawl knowledge in its location and have it reach the librarian.
   */
  wolf?: string;
  sinkBase?: string;
  /**
   * Suppress the stderr dev-microscope echo and the stdout summary line.
   * The run.log file is still written. TUI callers set this so they can render
   * their own clean closeout instead of leaking raw pipeline output.
   */
  quiet?: boolean;
  /**
   * Explicit KB roots for hosts whose effective env is not process.env (wolfd sandboxing): the inbox root (real emit),
   * the KB base, and the den's local state dir. Each defaults to the process env as before.
   */
  roots?: { opsRoot?: string; kbBase?: string; denLocal?: string };
}

/** One contribution that emit would (or did) hand to the inbox. */
export interface EmitContribution {
  kind: "topic" | "history";
  /** Batch topic slug (kind=topic) or "history". */
  topic: string;
  denTopicId: string;
  title: string;
  summary: string;
  /** Characters in the rendered body (size hint for review). */
  bodyChars: number;
  sourceCreated?: string;
  sourceUpdated?: string;
  currency: string;
  /** "emit" = new/changed (would be written); "skip" = unchanged (dedup). */
  status: "emit" | "skip";
  /** Content hash of the contribution (present when status is "emit"); the hub contribution check compares it. */
  contentHash?: string;
}

export interface EmitCrawlResult {
  emitted: number;
  skipped: number;
  dest: string;
  dir: string;
  /** Per-contribution detail, in plan order (history last). */
  contributions: EmitContribution[];
  /** What the port filed (status "emit"), in order. */
  delta: SubmitReceipt[];
  /** Contributions refused before submit because they may hold a secret (the same scan the hub applies on arrival, decision 0084). NOT counted in `emitted`, NOT submitted; they stay refused until the entry is edited or left out of the release. */
  rejected?: { denTopicId: string; message: string }[];
}

/** What filing one contribution did: sent, left out as already sent, or refused (a possible secret). */
type Filed = { kind: "filed"; receipt: SubmitReceipt } | { kind: "unchanged" } | { kind: "refused" };

export function emitCrawl(
  runDir: string,
  opts: EmitCrawlOptions
): EmitCrawlResult {
  const wolf = opts.wolf ?? process.env.WOLF_NAME ?? "scribe";
  const plan = readPlan(join(runDir, "plan.yaml"));
  const sink = createSink(`emit-${Date.now()}`, opts.sinkBase, opts.quiet);
  sink.log(`emit start: src=${runDir} domain=${plan.domain} dryRun=${!!opts.dryRun}`);

  // Resolve the inbox target. Dry-run writes into the sink so you can inspect
  // the exact contribution files; a real emit requires KB_OPS.
  const opsRoot = opts.dryRun ? sink.dir : (opts.roots?.opsRoot ?? process.env.KB_OPS);
  if (!opsRoot) {
    throw new Error(
      "KB_OPS is required to emit to the real inbox (or use --dry-run)."
    );
  }
  // Dry-run must NOT mutate the real den's emitted.json hash tracker, or the
  // subsequent real emit would see every contribution as "unchanged" and skip
  // it. Point denLocal at the sink too so the dry-run's hash writes are
  // throwaway.
  const denLocal = opts.dryRun
    ? join(sink.dir, "den-kb")
    : (opts.roots?.denLocal ?? join(process.env.WOLF_DEN ?? join(wolvesRoot(), "den"), "kb"));
  const roots: KbRoots = {
    kbBase: opts.roots?.kbBase ?? process.env.KB_BASE ?? "",
    opsRoot,
    denLocal,
  };

  // Load the staged topics + history produced by run/resume.
  const topicEntries = JSON.parse(
    readFileSync(join(runDir, "topics.json"), "utf-8")
  ) as [string, CrawlTopic][];
  const topics = new Map(topicEntries);

  // Temporal is recomputed deterministically from the source files.
  const files = discoverSources(plan.source, {
    include: plan.include,
    exclude: plan.exclude,
  });
  const dated = resolveDates(files, { useGit: isGitRepo(plan.source) });
  const byPath = new Map(dated.map((f) => [f.relPath, f]));

  let emitted = 0;
  let skipped = 0;
  const contributions: EmitContribution[] = [];
  const delta: SubmitReceipt[] = [];
  const rejected: { denTopicId: string; message: string }[] = [];
  /** File one contribution through the port. A real release scans for secrets first (a refused entry is never submitted and never recorded as sent). */
  const file = (input: SubmitInput): Filed => {
    // The scan runs on a dry run too, so the preview shows what a release would refuse.
    const { roots: _r, update: _u, allowedDomains: _a, ...fields } = input;
    const found = secretFindings(fields);
    if (found.length) {
      const list = found.map((f) => `${f.field} (${f.pattern})`).join(", ").slice(0, 300);
      rejected.push({ denTopicId: input.denTopicId, message: `contribution rejected: possible secret in ${list}. Edit the entry or leave it out of the release.` });
      console.error(`crawl: entry ${entryRef(input.denTopicId)} not submitted: possible secret in ${list}`);
      return { kind: "refused" };
    }
    // A write error aborts the release as it always did (the port reports it through onSkip and never throws).
    const receipt = opts.kb.submit(input, (why) => {
      throw new Error(why);
    });
    return receipt ? { kind: "filed", receipt } : { kind: "unchanged" };
  };

  for (const b of plan.batches) {
    const topic = topics.get(b.topic);
    if (!topic) continue;
    const batchFiles = b.files
      .map((rel) => byPath.get(rel))
      .filter((f): f is DatedFile => !!f);
    const temporal = computeTemporal(batchFiles);
    const currency = b.currency ?? plan.currency;
    const body = `${topic.body}${renderDecisions(topic.events ?? [])}`;

    const result = file({
      roots,
      wolf,
      denTopicId: `crawl-${plan.domain}-${b.topic}`,
      change: "create",
      domainHint: plan.domain,
      summary: topic.summary,
      body,
      sourceCreated: temporal.sourceCreated,
      sourceUpdated: temporal.sourceUpdated,
      dateBasis: temporal.dateBasis,
      dateConfidence: temporal.dateConfidence,
      currency,
      sourcePath: plan.source,
      origin: "crawl",
    });
    contributions.push({
      kind: "topic",
      topic: b.topic,
      denTopicId: `crawl-${plan.domain}-${b.topic}`,
      title: topic.title,
      summary: topic.summary,
      bodyChars: body.length,
      sourceCreated: temporal.sourceCreated,
      sourceUpdated: temporal.sourceUpdated,
      currency,
      status: result.kind === "filed" ? "emit" : "skip",
      contentHash: result.kind === "filed" ? result.receipt.contentHash : undefined,
    });
    if (body.length > CRAWL.bodyTargetChars) {
      sink.log(
        `emit: ${b.topic} body ${body.length} chars > target ${CRAWL.bodyTargetChars} ` +
          `(cap ${CRAWL.bodyMaxChars}) — consider splitting this batch`
      );
    }
    if (result.kind === "filed") {
      delta.push(result.receipt);
      emitted++;
      sink.log(`emit: ${b.topic} → ${result.receipt.denTopicId}`);
    } else if (result.kind === "unchanged") {
      skipped++;
      sink.log(`emit: ${b.topic} unchanged — skipped`);
    }
  }

  // The per-domain history entry (append-not-supersede; marked archived).
  try {
    const jr = JSON.parse(
      readFileSync(join(runDir, "history.json"), "utf-8")
    ) as JourneyResult;
    if (jr.journey && jr.journey.trim()) {
      const result = file({
        roots,
        wolf,
        denTopicId: `crawl-${plan.domain}-history`,
        change: "create",
        domainHint: plan.domain,
        summary: `Reconstructed timeline of ${plan.domain}${jr.from ? ` (${jr.from}–${jr.to})` : ""}.`,
        body: jr.journey,
        sourceCreated: jr.from,
        sourceUpdated: jr.to,
        dateBasis: "content",
        dateConfidence: jr.datedCount ? "high" : "none",
        currency: "archived",
        sourcePath: plan.source,
        origin: "crawl",
      });
      contributions.push({
        kind: "history",
        topic: "history",
        denTopicId: `crawl-${plan.domain}-history`,
        title: `${plan.domain} — reconstructed history`,
        summary: `Reconstructed timeline of ${plan.domain}${jr.from ? ` (${jr.from}–${jr.to})` : ""}.`,
        bodyChars: jr.journey.length,
        sourceCreated: jr.from,
        sourceUpdated: jr.to,
        currency: "archived",
        status: result.kind === "filed" ? "emit" : "skip",
        contentHash: result.kind === "filed" ? result.receipt.contentHash : undefined,
      });
      if (result.kind === "filed") {
        delta.push(result.receipt);
        emitted++;
        sink.log(`emit: history → ${result.receipt.denTopicId}`);
      } else if (result.kind === "unchanged") {
        skipped++;
      }
    }
  } catch {
    sink.log("emit: no history.json — skipping history entry");
  }

  const dest = `${opsRoot}/inbox/${wolf}`;
  sink.log(`emit done: ${emitted} emitted, ${skipped} unchanged → ${dest}`);
  if (!opts.quiet) {
    console.log(
      `\n${emitted} contribution(s) ${opts.dryRun ? "rendered (dry-run)" : "emitted"} → ${dest}` +
        `\nLog: ${sink.dir}`
    );
  }
  return { emitted, skipped, dest, dir: sink.dir, contributions, delta, ...(rejected.length ? { rejected } : {}) };
}
