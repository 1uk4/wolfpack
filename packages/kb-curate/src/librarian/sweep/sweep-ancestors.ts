/**
 * Ancestor repair in the live sweep (work-wolfpack-JuiR9G5). After a sweep placed entries, the ancestors of the leaves they landed in
 * are re-judged when their subtree grew (repairAncestors in rebuild.ts). This file is the wiring: load and save the per-section
 * "judged size" record, build the in-memory state of one domain, run the repair, and write the result through the SweepWriter.
 *
 * Cost order (kb-wolfpack-6owc8mz): (1) a cheap pass reads the `section:` line of the domain's entries (yielding every 50) and compares
 * the ancestors' subtree sizes with the judged record; when nothing grew, no vectors are loaded and no LLM is called. (2) Only then the
 * entry vectors are loaded (the embedder cache makes that a scan, not a re-embed) and repairAncestors runs: every judgeSplit call and the
 * k-means guard happen here, before any write, and no writer lock is held. The sweep's abort signal and a per-sweep judge cap bound it.
 *
 * Write sequence for one leaf's result (per entry, never a dangling section id as long as this process lives):
 *   1. compare-and-set: every entry to move is re-read; one that was deleted or re-sectioned during the judge call is skipped (reverted
 *      in the planned state), and `_sections.json` is hashed: if it changed since the state was read, the whole result is abandoned.
 *      Created child sections left with no entry by the skips are pruned from the plan.
 *   2. writeSections: the new tree lands FIRST, so every entry written afterwards points at a section that exists.
 *   3. each entry is patched (re-checked once more right before its write), then its entryPlaced event is appended.
 *   4. the sectionsReplaced event is appended.
 * A throw between 2 and 4 in this process: the new tree is adopted anyway, the entries that did not move are put back in the plan, and
 * children left empty are pruned from it, so the tree the sweep writes back matches the entries that really moved. A CRASH between 2 and 4
 * (no chance to prune) leaves the new sections on disk with some entries moved and the rest in the parent: still no dangling id, but
 * children that are still empty. Their ids are written to `_ancestor-created.json` BEFORE step 2 and the next sweep prunes the ones that
 * are still empty. (The commit path cannot carry `_sections.json`, which lives outside the KB base, so one atomic multi-file commit is
 * not available.) Known race: the `_sections.json` hash check and the step 2 write are not atomic with each other; a writer that lands in
 * that window is overwritten (the sweep is the only `_sections.json` writer on the hub, so the window is only a concurrent rebuild).
 * The ledger fold ignores `entry_placed` for a section it does not know, so a crash that leaves entry_placed without sections_replaced
 * is harmless to the fold.
 * `judged` advances only for results that landed (or needed no write); a judge that threw leaves its baseline alone.
 *
 * The record lives next to _sections.json (`_ancestor-judged.json`, one flat map section id → subtree size, written atomically). A
 * missing or corrupt file is read as empty: every ancestor is then just recorded, nothing is judged on that run.
 */
import { dirname, join } from "node:path";
import { parseFrontmatter, SECTION_TREE } from "@wolfpack/engine";
import { readState, writeStateAtomic } from "../state/curator-state.js";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import { ev } from "@wolfpack/kb-store/shared";
import type { Section } from "@wolfpack/kb-core/knowledge";
import { sectionsFile, readSectionIndex, placeEntryIds, sectionsFileSha1, listEntryIds, readEntryFile } from "@wolfpack/kb-store/store";
import { repairAncestors, type RebuildState } from "../rebuild/rebuild.js";
import { enginePartitioner, fileSplitCache } from "../tree/llm-split.js";
import { DEFAULT_RULES } from "../tree/tree-rules.js";
import type { SweepWriter } from "./sweep-writer.js";
import type { Engine } from "@wolfpack/engine";
import type { EntryVector } from "../state/embed.js";

export const ancestorJudgedFile = (r: KbRoots) => join(dirname(sectionsFile(r)), "_ancestor-judged.json");

/** The switch: SECTION_TREE.ancestorRepair, overridable at runtime by the env var KB_ANCESTOR_REPAIR=off|0|false. */
export function ancestorRepairEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = (env.KB_ANCESTOR_REPAIR ?? "").trim().toLowerCase();
  if (v === "off" || v === "0" || v === "false") return false;
  if (v === "on" || v === "1" || v === "true") return true;
  return SECTION_TREE.ancestorRepair;
}

function readJudged(roots: KbRoots): Map<string, number> {
  try {
    const raw = JSON.parse(readState(ancestorJudgedFile(roots)) ?? "") as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return new Map();
    return new Map(Object.entries(raw as Record<string, unknown>).filter((kv): kv is [string, number] => typeof kv[1] === "number" && kv[1] >= 0));
  } catch {
    return new Map(); // missing or corrupt: start empty
  }
}

function writeJudged(roots: KbRoots, judged: Map<string, number>, liveIds: Set<string>): void {
  const file = ancestorJudgedFile(roots);
  const out: Record<string, number> = {};
  for (const [k, v] of judged) if (liveIds.has(k)) out[k] = v; // drop sections that no longer exist
  const text = JSON.stringify(out);
  let current: string | null = null;
  try {
    current = readState(file);
  } catch {
    /* unreadable: treated as missing */
  }
  // Write only on change: a sweep with nothing to record leaves the KB exactly as before.
  if (current === text || (current === null && text === "{}")) return;
  writeStateAtomic(file, text);
}

const createdFile = (r: KbRoots) => join(dirname(sectionsFile(r)), "_ancestor-created.json");
function readCreated(roots: KbRoots): Set<string> {
  try {
    const raw = JSON.parse(readState(createdFile(roots)) ?? "") as unknown;
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}
function writeCreated(roots: KbRoots, ids: Set<string>): void {
  writeStateAtomic(createdFile(roots), JSON.stringify([...ids]));
}

export interface AncestorRepairInput {
  roots: KbRoots;
  engine: Engine;
  writer: SweepWriter;
  sections: Section[];
  /** domain → the leaf sections entries were just placed into. */
  placed: Map<string, Set<string>>;
  /** Entries pinned to a holder (they take no part in regrouping). */
  grouped: Set<string>;
  loadEntryVectors: () => Promise<EntryVector[]>;
  /** The sweep's abort signal: checked per domain, per leaf and per judge. */
  signal?: AbortSignal;
  notify?: (msg: string) => void;
}

const yieldLoop = () => new Promise<void>((r) => setImmediate(r));
const YIELD_EVERY = 50;
const sectionsHash = (roots: KbRoots): string => sectionsFileSha1(roots);
const sectionLineOf = (listed: ReadonlyMap<string, string>, roots: KbRoots, domain: string, id: string): string | undefined => {
  try {
    const raw = readEntryFile(roots, domain, id);
    if (raw === null) return undefined;
    return listed.get(id) || String(parseFrontmatter(raw).fields.section ?? "");
  } catch {
    return undefined;
  }
};

/** The `section:` of every entry of a domain (no vectors), and the titles for the proposer. Yields to the loop every 50 files. */
async function readAssignment(roots: KbRoots, domain: string, grouped: Set<string>) {
  const assignment = new Map<string, string>();
  const info = new Map<string, { title: string; summary?: string }>();
  let ids: string[] = [];
  try {
    ids = listEntryIds(roots, domain);
  } catch {
    return { assignment, info };
  }
  let n = 0;
  const listed = readSectionIndex(roots); // one read per call
  for (const id of ids) {
    if (n++ % YIELD_EVERY === YIELD_EVERY - 1) await yieldLoop();
    if (grouped.has(id)) continue;
    try {
      const { fields } = parseFrontmatter(
        readEntryFile(roots, domain, id) ??
          (() => {
            throw new Error("gone");
          })(),
      );
      const sec = listed.get(id) || String(fields.section ?? "");
      if (!sec) continue;
      assignment.set(id, sec);
      info.set(id, { title: String(fields.title ?? id), ...(fields.summary ? { summary: String(fields.summary) } : {}) });
    } catch {
      /* unreadable entry: left out of the plan */
    }
  }
  return { assignment, info };
}

/** Subtree entry count of every section, from the assignment. */
function subtreeSizes(sections: Section[], assignment: Map<string, string>): Map<string, number> {
  const parent = new Map(sections.map((s) => [String(s.id), s.parent ? String(s.parent) : null]));
  const size = new Map<string, number>();
  for (const sid of assignment.values()) for (let cur: string | null | undefined = sid; cur; cur = parent.get(cur)) size.set(cur, (size.get(cur) ?? 0) + 1);
  return size;
}

function ancestorsOf(sections: Section[], leaf: string): string[] {
  const by = new Map(sections.map((s) => [String(s.id), s]));
  const out: string[] = [];
  for (let cur = by.get(leaf)?.parent ? by.get(String(by.get(leaf)!.parent)) : undefined; cur; cur = cur.parent ? by.get(String(cur.parent)) : undefined)
    out.push(String(cur.id));
  return out;
}

/** Drop created sections that ended with no entry, fix the parents' child lists, and recount direct members. */
function pruneAndRecount(state: RebuildState, created: Set<string>): void {
  const size = subtreeSizes(state.sections, state.assignment);
  const gone = new Set([...created].filter((id) => !(size.get(id) ?? 0)));
  state.sections = state.sections.filter((s) => !gone.has(String(s.id)));
  const direct = new Map<string, number>();
  for (const sid of state.assignment.values()) direct.set(sid, (direct.get(sid) ?? 0) + 1);
  for (const s of state.sections) {
    s.childIds = (s.childIds as unknown as string[]).filter((c) => !gone.has(String(c))) as never;
    s.memberCount = direct.get(String(s.id)) ?? 0;
  }
}

/** Returns the sections to continue with (unchanged when nothing was created). Never throws; `judged` is saved in a finally. */
export async function repairAncestorsAfterSweep(inp: AncestorRepairInput): Promise<Section[]> {
  const { roots, notify, signal } = inp;
  let sections = inp.sections;
  const valid = readJudged(roots); // only baselines that are true: saved at the end, whatever happens
  const budget = { left: SECTION_TREE.rules.ancestorMaxJudgesPerSweep };
  let vectors: EntryVector[] | undefined;
  try {
    sections = await pruneLeftovers(roots, sections, inp.writer, notify);
    for (const [domain, leaves] of inp.placed) {
      if (signal?.aborted) break;
      if (!sections.some((s) => String(s.domain) === domain)) continue;
      // (1) cheap pass: has anything grown since it was last judged?
      const { assignment, info } = await readAssignment(roots, domain, inp.grouped);
      const size = subtreeSizes(
        sections.filter((s) => String(s.domain) === domain),
        assignment,
      );
      let grown = false;
      for (const leaf of leaves)
        for (const a of ancestorsOf(sections, leaf)) {
          const was = valid.get(a),
            now = size.get(a) ?? 0;
          if (was === undefined) valid.set(a, now); // first sight: record only
          else if (now >= was * (1 + SECTION_TREE.rules.ancestorGrowth)) grown = true;
        }
      if (!grown) continue;
      // (2) vectors (the embedder cache: unchanged entries are not re-embedded), then the judgements: no lock, no write yet
      vectors ??= await inp.loadEntryVectors();
      const vec = new Map<string, number[]>();
      for (const v of vectors)
        if (v.domain === domain && !inp.grouped.has(v.entryId) && Array.isArray(v.vector) && v.vector.length > 0) vec.set(v.entryId, v.vector as number[]);
      for (const id of [...assignment.keys()]) if (!vec.has(id)) assignment.delete(id); // no vector: not part of the plan
      const ctx = {
        partitioner: enginePartitioner(inp.engine),
        cache: fileSplitCache(join(roots.denLocal, "split-cache.json")),
        info,
        domainSize: vec.size,
        notify,
        signal,
        judgeBudget: budget,
      };
      for (const leaf of leaves) {
        if (signal?.aborted) break;
        const treeHash = sectionsHash(roots);
        const before = new Map(assignment);
        const scratch = new Map(valid);
        const state: RebuildState = { sections: structuredClone(sections.filter((s) => String(s.domain) === domain)), assignment: new Map(assignment) };
        const created = await repairAncestors(state, leaf, vec, domain, DEFAULT_RULES, { ...ctx, judged: scratch });
        if (!created.length) {
          for (const [k, v] of scratch) valid.set(k, v);
          continue;
        }
        const out = { adopted: false };
        let landed = false,
          failure: unknown;
        try {
          landed = await applyResult({ ...inp, sections, domain, state, before, created: new Set(created), treeHash, out });
        } catch (e) {
          failure = e;
        }
        if (out.adopted) {
          // the new tree is on disk: whatever step 3 managed, the sweep must write back THIS tree, never the old one
          for (const [k, v] of state.assignment) assignment.set(k, v);
          sections = [...sections.filter((s) => String(s.domain) !== domain), ...state.sections];
        }
        if (failure) throw failure;
        if (!landed) {
          notify?.(`sweep: ancestor repair in ${domain} abandoned for this tick (the tree changed under it)`);
          continue;
        }
        for (const [k, v] of scratch) valid.set(k, v);
      }
    }
  } catch (err) {
    notify?.(`sweep: ancestor repair failed (skipped): ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    try {
      writeJudged(roots, valid, new Set(sections.map((s) => String(s.id))));
    } catch {
      /* the record is advisory */
    }
  }
  return sections;
}

/** Remove sections an earlier repair created (listed in _ancestor-created.json) that still hold no entry and no child. */
async function pruneLeftovers(roots: KbRoots, sections: Section[], writer: SweepWriter, notify?: (msg: string) => void): Promise<Section[]> {
  const listed = readCreated(roots);
  if (!listed.size) return sections;
  // Its own compare-and-set step: hash the tree, read the entries (grouped ones too: they sit in a section as well), then re-check the
  // hash right before the write. A changed tree skips the prune for this tick (the trail stays, the next sweep tries again).
  const treeHash = sectionsHash(roots);
  const live = new Set<string>();
  const domains = new Set(sections.filter((s) => listed.has(String(s.id))).map((s) => String(s.domain)));
  for (const domain of domains) {
    const { assignment } = await readAssignment(roots, domain, new Set());
    for (const sid of assignment.values()) live.add(sid);
  }
  const dead = sections.filter((s) => listed.has(String(s.id)) && !live.has(String(s.id)) && !(s.childIds as unknown as string[]).length);
  const gone = new Set(dead.map((s) => String(s.id)));
  if (gone.size) {
    if (sectionsHash(roots) !== treeHash) {
      notify?.("sweep: ancestor repair prune skipped (the tree changed under it)");
      return sections;
    }
    sections = sections.filter((s) => !gone.has(String(s.id)));
    for (const s of sections) s.childIds = (s.childIds as unknown as string[]).filter((c) => !gone.has(String(c))) as never;
    await writer.writeSectionsMerged(roots, sections, new Set()); // entryIds of every section come from the file as it is now
    // After the write, as the owner asked: a crash in between leaves a tree without the event, and the next sweep's prune finds nothing
    // listed to do; the fold then still has the section, which section_removed events would have dropped.
    await writer.appendLedger(
      roots,
      dead.map((s) => ev.sectionRemoved(String(s.id), String(s.domain))),
    );
  }
  writeCreated(roots, new Set([...listed].filter((id) => !gone.has(id) && sections.some((s) => String(s.id) === id) && !live.has(id))));
  return sections;
}

/** Steps 1-4 of the write sequence (see the header). False when the result was abandoned before anything was written. `out.adopted` is set once the new tree is on disk. */
async function applyResult(
  a: AncestorRepairInput & {
    domain: string;
    state: RebuildState;
    before: Map<string, string>;
    created: Set<string>;
    treeHash: string;
    out: { adopted: boolean };
  },
): Promise<boolean> {
  const { roots, domain, state, before, created, writer } = a;
  const listedAt = readSectionIndex(roots);
  const stillThere = (id: string) => sectionLineOf(listedAt, roots, domain, id) === before.get(id);
  // 1. compare-and-set
  const moves = [...state.assignment].filter(([id, sec]) => before.get(id) !== sec);
  let skipped = 0;
  for (const [id] of moves)
    if (!stillThere(id)) {
      state.assignment.set(id, before.get(id)!);
      skipped++;
    }
  if (skipped) pruneAndRecount(state, created);
  if (!moves.some(([id, sec]) => state.assignment.get(id) === sec && before.get(id) !== sec)) return true; // every planned move was skipped: nothing to write, and the baselines still advance
  if (sectionsHash(roots) !== a.treeHash) return false;
  const snapshot = () => state.sections.map(({ dirty: _d, ...rest }) => rest) as unknown as Array<Record<string, unknown>>;
  const others = () => [...a.sections.filter((s) => String(s.domain) !== domain)];
  // entryIds follow the entries, never run ahead of them: the first tree write carries the membership from before the moves (new sections
  // start empty); once the entry writes are done (or stopped) the membership is re-derived from the section lines on disk.
  const baseIds = new Map(state.sections.map((s) => [String(s.id), s.entryIds ? [...s.entryIds] : undefined]));
  const preMoveIds = () => {
    for (const s of state.sections) {
      const had = baseIds.get(String(s.id));
      s.entryIds = had ? [...had] : created.has(String(s.id)) ? [] : undefined;
    }
  };
  // 2. the tree first; the new ids are recorded before, so a crash leaves a trail the next sweep can prune
  const listed = readCreated(roots);
  writeCreated(roots, new Set([...listed, ...created]));
  preMoveIds();
  await writer.writeDomainSections(roots, domain, state.sections, { reconcile: false, fallbackOthers: others() });
  a.out.adopted = true;
  // 3. entries, each re-checked right before its write
  let late = 0;
  const moved = new Set<string>();
  const ownMoves = () => [...moved].map((id) => ({ id, to: state.assignment.get(id)! }));
  try {
    for (const [id, sec] of moves) {
      if (state.assignment.get(id) !== sec) continue;
      if (!stillThere(id)) {
        state.assignment.set(id, before.get(id)!);
        late++;
        continue;
      }
      placeEntryIds(state.sections, [{ id, to: sec }]); // membership is the tree: no entry file is written
      moved.add(id);
      await writer.appendLedger(roots, [ev.entryPlaced({ entryId: id, sectionId: sec, basis: "routed", fit: 1 })]);
    }
  } catch (e) {
    // what did not move stays in its old section; children left empty leave the tree the sweep writes back
    for (const [id] of moves) if (!moved.has(id)) state.assignment.set(id, before.get(id)!);
    pruneAndRecount(state, created);
    try {
      // best effort, after the entry_placed events: the ledger fold then takes the tree that is really on disk
      await writer.writeDomainSections(roots, domain, state.sections, { reconcile: true, moves: ownMoves(), fallbackOthers: others() });
      await writer.appendLedger(roots, [ev.sectionsReplaced(domain, snapshot())]);
    } catch (e2) {
      a.notify?.(`sweep: ancestor repair in ${domain}: sectionsReplaced not recorded (${e2 instanceof Error ? e2.message : String(e2)})`);
    }
    throw e;
  } // on a throw the trail stays: the next sweep prunes whatever is still empty
  try {
    writeCreated(roots, new Set([...readCreated(roots)].filter((id) => !created.has(id))));
  } catch {
    /* the trail is advisory */
  }
  if (late) pruneAndRecount(state, created);
  await writer.writeDomainSections(roots, domain, state.sections, { reconcile: true, moves: ownMoves(), fallbackOthers: others() }); // the file's membership plus the moves that landed
  // 4. the ledger event of the new tree
  await writer.appendLedger(roots, [ev.sectionsReplaced(domain, snapshot())]);
  // no entry file was written: the digest is how mirrors learn the new membership (a commit only when it changed)
  await writer.renderDomain(roots, domain);
  a.notify?.(
    `sweep: ancestor repair in ${domain}: ${created.size} new section(s), ${moves.length - skipped - late} entr${moves.length - skipped - late === 1 ? "y" : "ies"} moved`,
  );
  return true;
}
