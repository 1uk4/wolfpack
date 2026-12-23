/**
 * The promote pass: consolidation only folds the pool into session topics; this is the separate step that publishes
 * topics to the KB and retires the ones that are done. Pure over injected deps (the KB promote, the receipt lookup, the
 * alias resolver, the held-topic rewrite), so memory imports no kb internals.
 *
 * Triggers: the owner clicks Promote (all topics, or the given ids); a feature graduates (topics sourced from it);
 * the daily pass (topics whose source threads have all been quiet 8 active hours). `keep_local` topics are never
 * promoted by a pass; only an explicit owner click on that id does.
 *
 * Retiring (move to `retired/` beside `evicted/`, never a delete) needs all three: promoted, a create/merge receipt
 * confirmed it, inactive 8 active hours. A still-active topic stays local even when promoted. Nothing closes threads.
 */
import { existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { activeHoursSince } from "../pool/active-hours.js";
import { readPromoteState, updateTopicState, type PromoteState, type TopicPromoteState } from "../pool/promote-state.js";
import type { TopicOutcome } from "../den/topic-outcome.js";
import { bodyHash } from "../den/den.js";
import { recordReject, recordRouting, routingHint } from "../den/routing-index.js";
import { readTopics, writeTopic, type TopicFile } from "../session/memory.js";
import { readDenTopics } from "../den/den.js";

/**
 * The topics a promote pass works on. The den topic files are the source of truth (merge-*, new-* and hand-edited
 * ones included): their title, summary and body win. The session copy only lends metadata (keep_local, sources,
 * activity clock, routing hint, state). A session topic with no den file yet is still included. A den topic marked
 * `promotable: false` is held back and not promoted.
 */
function promoteSources(den: string, root: string): TopicFile[] {
  const session = new Map(readTopics(root).map((t) => [t.id, t]));
  const out: TopicFile[] = [];
  const seen = new Set<string>();
  const state = readPromoteState(den).topics;
  for (const d of readDenTopics(den)) {
    seen.add(d.id);
    if (!d.promotable) continue;
    const s = session.get(d.id);
    // A den-only topic has no session file for retireTopic to move: its retired mark (or its own keep_local flag) is what stops it.
    // A parked den-only topic stays listed (its parked mark lives in promote state): it is not sent again, but its receipt is read below.
    if (!s && state[d.id]?.retiredAt) continue;
    out.push({
      ...(s ?? {}),
      id: d.id,
      title: d.title,
      summary: d.summary,
      updated: d.updated || s?.updated || "",
      body: d.body,
      filename: s?.filename ?? basename(d.filePath),
      ...(s
        ? {}
        : { ...(d.domain ? { domain: d.domain } : {}), ...(d.keepLocal ? { keepLocal: true } : {}), ...(d.routingHint ? { routingHint: d.routingHint } : {}) }),
      ...(d.work ? { work: d.work } : {}),
      ...(d.feature ? { feature: d.feature } : {}),
    });
  }
  for (const s of session.values()) if (!seen.has(s.id)) out.push(s);
  return out;
}

export const QUIET_ACTIVE_HOURS = 8;
export const RETIRED_DIR = "retired";

export type PassTrigger = { kind: "owner"; ids?: string[] } | { kind: "graduation"; featureId: string } | { kind: "daily" } | { kind: "migration" };

export type { TopicOutcome };

export interface PassDeps {
  /** Distill and emit these topics to the KB (never throws for one bad topic). */
  promote: (topics: TopicFile[], targets: Record<string, string>) => Promise<void>;
  outcomeOf: (topic: TopicFile) => TopicOutcome;
  /** The kb package's resolveAliasedEntry, as a function: id → live entry id (following retirement) or null. */
  resolveEntry: (entryId: string) => string | null;
  /** One forced rewrite of a held topic; true when the topic is now fine to promote. */
  rewriteHeld: (topic: TopicFile, reason: string) => Promise<boolean>;
}

export interface PassOptions extends PassDeps {
  den: string;
  /** The session topics directory (`<den>/.memory/sessions/durable`). */
  root: string;
  trigger: PassTrigger;
  now?: Date;
}

export interface PassResult {
  promoted: string[];
  retired: string[];
  parked: string[];
  held: string[];
  /** Topics the KB rejected this pass: kept, marked, not sent again as they are. */
  rejected: string[];
}

/** The activity clock of a topic: its last note, else its updated stamp, else null (treated as long quiet). */
export function topicActivity(t: TopicFile): Date | null {
  const raw = t.lastNote ?? (t.updated ? `${t.updated.trim().replace(" ", "T")}${/(Z|[+-]\d\d:?\d\d)$/.test(t.updated.trim()) ? "" : "Z"}` : "");
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Quiet = at least `QUIET_ACTIVE_HOURS` active hours since the topic's last note. A topic with no clock is quiet. */
export function isQuiet(den: string, t: TopicFile): boolean {
  const at = topicActivity(t);
  return at === null || activeHoursSince(den, at) >= QUIET_ACTIVE_HOURS;
}

type PromoteTopics = PromoteState["topics"];

/** A den-only topic parked in the promote state: no session file to carry the mark. It is never sent again while parked. */
function parkedDenOnly(state: PromoteTopics, root: string, t: TopicFile): boolean {
  return state[t.id]?.state === "parked" && !existsSync(join(root, t.filename));
}

/** The KB rejected exactly this title and body: sending it again would only earn the same reject. */
function rejectedAsIs(state: PromoteTopics, t: TopicFile): boolean {
  const h = state[t.id]?.rejectedHash;
  return h !== undefined && h === bodyHash(`${t.title}\n${t.body}`);
}

function selects(den: string, t: TopicFile, trigger: PassTrigger): boolean {
  switch (trigger.kind) {
    case "owner":
      return trigger.ids ? trigger.ids.includes(t.id) : !t.keepLocal;
    case "graduation":
      return !t.keepLocal && (t.sources ?? []).includes(trigger.featureId);
    case "daily":
      return !t.keepLocal && isQuiet(den, t);
    // Only an explicit "legacy" source (stamped by topics-migrate) marks a legacy topic; a missing field never does.
    case "migration":
      return !t.keepLocal && (isQuiet(den, t) || (t.sources ?? []).includes("legacy"));
  }
}

/** Move a topic to `<root>/retired/`. Never deletes; an older retired file of the same name keeps a dated name. */
export function retireTopic(root: string, t: TopicFile, now: Date): void {
  const dest = join(root, RETIRED_DIR);
  mkdirSync(dest, { recursive: true });
  const target = existsSync(join(dest, t.filename)) ? join(dest, t.filename.replace(/\.md$/, `-${now.getTime().toString(36)}.md`)) : join(dest, t.filename);
  if (existsSync(join(root, t.filename))) renameSync(join(root, t.filename), target); // a den-only topic has no session file
}

export async function runPromotePass(opts: PassOptions): Promise<PassResult> {
  const { den, root, trigger } = opts;
  const now = opts.now ?? new Date();
  const result: PassResult = { promoted: [], retired: [], parked: [], held: [], rejected: [] };

  // Listed once, before promote: a topic promote marks promotable:false must still reach the held branch below.
  const sources = promoteSources(den, root);
  // The promote state is read once per pass: the two tests below ask it about every topic.
  const before = readPromoteState(den).topics;
  let afterPromote = false;
  const chosen = sources.filter((t) => selects(den, t, trigger) && !parkedDenOnly(before, root, t) && !rejectedAsIs(before, t));
  if (chosen.length) {
    // A routing hint is resolved now; a hint whose entry is gone is dropped from the topic.
    const targets: Record<string, string> = {};
    for (const t of chosen) {
      if (!t.routingHint) continue;
      const live = opts.resolveEntry(t.routingHint);
      if (live) targets[t.id] = live;
      if (live !== t.routingHint && existsSync(join(root, t.filename))) writeTopic(root, { ...t, routingHint: live ?? undefined });
    }
    await opts.promote(chosen, targets);
    afterPromote = true;
    for (const t of chosen) result.promoted.push(t.id);
  }

  // One more read, only when promote ran (it may write state, e.g. an absorbed receipt); after that the loop keeps this copy current itself.
  const live: PromoteTopics = afterPromote ? readPromoteState(den).topics : { ...before };
  const patch = (id: string, p: TopicPromoteState): void => {
    updateTopicState(den, id, p);
    live[id] = { ...live[id], ...p };
  };
  const chosenIds = new Set(chosen.map((t) => t.id));
  for (const t of sources) {
    const resolvingPark = !chosenIds.has(t.id) && parkedDenOnly(before, root, t);
    if (chosenIds.has(t.id) || resolvingPark) {
      const out = opts.outcomeOf(t);
      // A parked den-only topic only reads its receipt: still parked, pending or held leaves it as it is.
      if (resolvingPark && out.kind !== "create" && out.kind !== "merge" && out.kind !== "reject") continue;
      if (resolvingPark) patch(t.id, { state: undefined });
      if (out.kind === "create" || out.kind === "merge") {
        recordRouting(den, t.id, out.entryIds, now);
        patch(t.id, { promotedAt: now.toISOString(), receipt: { outcome: out.kind, entryIds: out.entryIds } });
      } else if (out.kind === "reject") {
        recordReject(den, t.id, now);
        // The KB said this is not knowledge. The topic stays (a reject never retires it: decision 0083, which replaces the
        // quiet retire of work-wolfpack-64n2bO3); this exact body is not sent again, an edit makes it eligible.
        patch(t.id, {
          promotedAt: now.toISOString(),
          receipt: { outcome: "reject", entryIds: [] },
          rejectedHash: bodyHash(`${t.title}\n${t.body}`),
          ...(out.reason ? { rejectedReason: out.reason } : {}),
        });
        result.rejected.push(t.id);
        continue;
      } else if (out.kind === "parked") {
        // A den-only topic has no session file: its parked mark lives in promote state only (below), never a new session file.
        if (t.state !== "parked" && existsSync(join(root, t.filename)))
          writeTopic(root, { ...t, updated: t.updated, lastNote: t.lastNote, keepLocal: t.keepLocal, state: "parked" });
        patch(t.id, { state: "parked" });
        result.parked.push(t.id);
        continue;
      } else if (out.kind === "held") {
        result.held.push(t.id);
        // The one retry belongs to this exact title and body: an edit since the failed rewrite earns a new one.
        const held = live[t.id];
        const heldHash = bodyHash(`${t.title}\n${t.body}`);
        const seen = held?.heldRewriteTried && held.heldHash === heldHash;
        if (seen) {
          patch(t.id, { retiredAt: now.toISOString() });
          retireTopic(root, t, now);
          result.retired.push(t.id);
        } else {
          patch(t.id, { heldRewriteTried: true, heldHash });
          const fixed = await opts.rewriteHeld(t, out.reason);
          if (fixed) {
            const again = readTopics(root).find((x) => x.id === t.id);
            if (again) {
              await opts.promote([again], again.routingHint ? { [again.id]: again.routingHint } : {});
              const o2 = opts.outcomeOf(again);
              if (o2.kind === "create" || o2.kind === "merge") {
                recordRouting(den, t.id, o2.entryIds, now);
                patch(t.id, { promotedAt: now.toISOString(), receipt: { outcome: o2.kind, entryIds: o2.entryIds }, heldRewriteTried: false });
              }
            }
          }
        }
        continue;
      }
    }
    // Retire rule: promoted + confirmed by a create/merge receipt + inactive 8 active hours.
    const st = live[t.id];
    const confirmed = st?.promotedAt && (st.receipt?.outcome === "create" || st.receipt?.outcome === "merge");
    if (confirmed && isQuiet(den, t) && !st?.retiredAt) {
      patch(t.id, { retiredAt: now.toISOString() });
      retireTopic(root, t, now);
      result.retired.push(t.id);
    }
  }
  return result;
}

/** Set or clear a topic's `keep_local` flag, keeping every other field. False when the topic does not exist. */
export function setKeepLocal(root: string, topicId: string, keepLocal: boolean): boolean {
  const t = readTopics(root).find((x) => x.id === topicId);
  if (!t) return false;
  writeTopic(root, {
    id: t.id,
    title: t.title,
    summary: t.summary,
    updated: t.updated,
    body: t.body,
    domain: t.domain,
    sources: t.sources,
    lastNote: t.lastNote,
    state: t.state,
    keepLocal: keepLocal || undefined,
    routingHint: t.routingHint,
  });
  return true;
}

/** 180 KB across all session topics. */
export const TOPICS_BYTE_CAP = 180 * 1024;
/** An oversized topic (characters) must be split by subject. */
export const TOPIC_CHAR_CAP = 8000;

/**
 * Keep the session topics under `maxBytes` in total. Least recently updated first, never a keep-local topic: a topic a
 * receipt confirmed is retired (retired/), any other is evicted (evicted/). Both are moves, never deletes.
 */
export function enforceByteCap(o: { den: string; root: string; maxBytes?: number; now?: Date }): { retired: string[]; evicted: string[] } {
  const max = o.maxBytes ?? TOPICS_BYTE_CAP;
  const now = o.now ?? new Date();
  const out = { retired: [] as string[], evicted: [] as string[] };
  const topics = readTopics(o.root).map((t) => ({
    t,
    bytes: (() => {
      try {
        return statSync(join(o.root, t.filename)).size;
      } catch {
        return 0;
      }
    })(),
  }));
  const states = readPromoteState(o.den).topics; // read once; only this loop writes it below, one topic each
  let total = topics.reduce((n, x) => n + x.bytes, 0);
  if (total <= max) return out;
  const stamp = (t: TopicFile) => topicActivity({ ...t, lastNote: undefined })?.getTime() ?? 0;
  const order = topics.filter((x) => !x.t.keepLocal).sort((a, b) => stamp(a.t) - stamp(b.t) || (a.t.filename < b.t.filename ? -1 : 1));
  for (const { t, bytes } of order) {
    if (total <= max) break;
    const st = states[t.id];
    const confirmed = !!st?.promotedAt && (st.receipt?.outcome === "create" || st.receipt?.outcome === "merge");
    if (confirmed) {
      updateTopicState(o.den, t.id, { retiredAt: now.toISOString() });
      retireTopic(o.root, t, now);
      out.retired.push(t.id);
    } else {
      const dest = join(o.root, "evicted");
      mkdirSync(dest, { recursive: true });
      const name = existsSync(join(dest, t.filename)) ? t.filename.replace(/\.md$/, `-${now.getTime().toString(36)}.md`) : t.filename;
      renameSync(join(o.root, t.filename), join(dest, name));
      out.evicted.push(t.id);
    }
    total -= bytes;
  }
  return out;
}

/** The target hint for a new topic on `subject`: its KB entry, resolved now through `resolveEntry`. */
export function targetHint(den: string, subject: string, resolveEntry: (id: string) => string | null): string | null {
  return routingHint(den, subject, resolveEntry);
}
