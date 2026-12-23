// split from rebuild.ts: pure move, no logic change.
import { parseFrontmatter } from "@wolfpack/engine";
import type { Section } from "@wolfpack/kb-core/knowledge";
import { listEntryIdsAt, readEntryFileAt } from "@wolfpack/kb-store/store";
import type { EntryVector } from "../state/embed.js";
import { collapseGuardFires } from "@wolfpack/kb-store/store";
import { anchorOf, groupOf } from "@wolfpack/kb-store/store";
import { DEFAULT_RULES, unit, meanVec } from "../tree/tree-rules.js";
import { RebuildPlan, RebuildEntry, RebuildState } from "./rebuild-types.js";
import { Tree } from "./rebuild-tree.js";
import { rootTitleId } from "./rebuild-label.js";

// ── proposal ─────────────────────────────────────────────────────────────────

export function renderProposal(plan: RebuildPlan): string {
  const t = new Tree(plan.state, new Map(), plan.domain, new Set(plan.grouped.keys()));
  const title = new Map(plan.entries.map((e) => [e.id, e.title]));
  const secTitle = (id: string) => plan.state.sections.find((s) => String(s.id) === id)?.title || id;
  const lines: string[] = [];
  lines.push(`# KB rebuild proposal: ${plan.domain}`, "");
  const kept = plan.labelKept.size,
    relabel = plan.reused.size - kept;
  lines.push(
    `${plan.entries.length} entries${plan.grouped.size ? ` (+${plan.grouped.size} grouped, pinned to their holders)` : ""}, ${plan.state.sections.length} sections, built ${plan.from === "current" ? "from the current tree" : "from scratch (one root)"}: ${kept} keep id and name, ${relabel} keep the id but are re-named, ${plan.state.sections.length - plan.reused.size} are new. Nothing was written to the KB.`,
    "",
  );
  if (plan.oldSectionCount !== undefined && collapseGuardFires(plan.oldSectionCount, plan.state.sections.length)) {
    lines.push(
      `> **Collapse guard would fire:** the new tree has ${plan.state.sections.length} sections, fewer than half of the current ${plan.oldSectionCount}. \`rebuild --yes\` aborts unless \`--allow-collapse\` is given.`,
      "",
    );
  } else if (plan.oldSectionCount !== undefined) {
    lines.push(`Collapse guard: not triggered (${plan.oldSectionCount} sections now, ${plan.state.sections.length} proposed).`, "");
  }
  lines.push(
    "A dry run still makes LLM label calls and may add vectors to the embedding cache; it changes no entry file, no sections file and no ledger (it does save the LLM split answers in the den-local split-cache.json, which a later `--yes` reuses).",
    "",
  );
  lines.push("## Tree", "");
  const walk = (s: Section, indent: string) => {
    const direct = t.direct(String(s.id));
    const total = t.subtree(String(s.id)).length;
    const left = plan.leftovers.get(String(s.id));
    lines.push(
      `${indent}- **${s.title || s.id}** \`${s.id}\` ${plan.labelKept.has(String(s.id)) ? "[reused]" : plan.reused.has(String(s.id)) ? "[id reused, re-named]" : "[new]"} — ${total} entries${t.kids(String(s.id)).length ? ` (${direct.length} direct${left ? `, ${left.length} leftover` : ""})` : ""}`,
    );
    for (const k of t.kids(String(s.id))) walk(k, indent + "  ");
  };
  for (const r of plan.state.sections.filter((s) => s.parent === null)) walk(r, "");
  const rootsTotal = plan.state.sections.filter((s) => s.parent === null).reduce((n, r) => n + t.subtree(String(r.id)).length, 0);
  lines.push(
    "",
    `Totals: the top-level sections hold ${rootsTotal} of ${plan.entries.length} entries${rootsTotal === plan.entries.length ? "" : " — MISMATCH, do not commit"}.`,
  );
  lines.push("", "## Dissolved roots", "");
  if (!plan.dissolved.length) lines.push("none");
  for (const id of plan.dissolved) lines.push(`- \`${id}\`: lone root; its children are now top-level sections and its own entries moved into them`);
  lines.push("", "## Folded (small top-level sections, under the nearest section)", "");
  if (!plan.folds.length) lines.push("none");
  for (const f of plan.folds)
    lines.push(
      `- ${f.title || f.id} \`${f.id}\` → ${f.intoPath?.length ? f.intoPath.join(" > ") : f.intoTitle || f.into} \`${f.into}\` (cosine ${f.cos.toFixed(2)})`,
    );
  lines.push("", "## Leftovers (fit no group, stay direct entries of the parent)", "");
  if (!plan.leftovers.size) lines.push("none");
  for (const [sid, es] of plan.leftovers) {
    lines.push(`- ${secTitle(sid)} \`${sid}\``);
    for (const e of es) lines.push(`  - ${title.get(e)} (${e})`);
  }
  lines.push("", "## Moves (refinement)", "");
  if (!plan.moves.length) lines.push("none");
  for (const m of plan.moves)
    lines.push(
      `- ${m.title} (${m.id}): ${secTitle(m.from)} → ${secTitle(m.to)} (own ${m.own.toFixed(2)}, other ${m.better.toFixed(2)})${m.crossApproved ? " — APPROVED cross-section move (applied)" : ""}${m.staysInParent ? " — then fits none of its children: stays a direct entry there" : ""}`,
    );
  lines.push("", "## Proposed cross-section moves (needs approval)", "");
  if (!plan.crossMoves.length) lines.push("none");
  else
    lines.push(
      "Not applied: the better target is under a different top-level section. Re-run with `--approve-move <entryId>` (repeatable) to apply selected ones, or `--apply-cross-moves` for all.",
      "",
    );
  for (const m of plan.crossMoves)
    lines.push(
      `- ${m.title} (${m.id}): ${secTitle(m.from)} → ${secTitle(m.to)} (similarity to own section ${m.own.toFixed(2)}, to the target ${m.better.toFixed(2)}; top level: ${secTitle(rootTitleId(plan, m.from))} → ${secTitle(rootTitleId(plan, m.to))})`,
    );
  for (const b of plan.blockedApprovals)
    lines.push(
      "",
      `Approved move NOT applied (blocked by minGroup): ${title.get(b.id) ?? b.id} (${b.id}) — its section ${secTitle(b.from)} would drop below ${DEFAULT_RULES.minGroup} entries.`,
    );
  if (plan.unmatchedApprovals.length)
    lines.push("", `Approved moves that matched no proposed cross-section move (nothing applied): ${plan.unmatchedApprovals.join(", ")}`);
  const fallbacks = plan.judged.filter((j) => j.fallbackReason);
  lines.push("", "## k-means fallbacks (the LLM proposal failed)", "");
  if (!fallbacks.length) lines.push("none");
  else {
    lines.push(
      `> **${fallbacks.length} section(s) were decided by k-means because the LLM call failed.** A real run (\`--yes\`) aborts unless \`--allow-kmeans-fallback\` is given; re-run the dry run to ask again.`,
      "",
    );
    for (const j of fallbacks)
      lines.push(`- ${secTitle(j.id)} \`${j.id}\` (${j.n} direct): ${j.outcome === "split" ? "split" : "kept whole"} by k-means; reason: ${j.fallbackReason}`);
  }
  lines.push("", "## Judged by the split rule", "");
  const judgedNow = plan.judged.filter((j) => j.outcome !== "below-threshold");
  if (!judgedNow.length) lines.push("none");
  for (const j of judgedNow) {
    lines.push(`- ${secTitle(j.id)} \`${j.id}\` (${j.n} direct): ${j.outcome === "split" ? "split" : "kept whole"}`);
    for (const n of j.notes ?? []) lines.push(`  ${n}`);
  }
  const below = plan.judged.length - judgedNow.length;
  if (below) lines.push(`- ${below} section(s) at or below the split threshold were not judged`);
  lines.push("", "## Rejected / not split", "");
  if (!plan.rejected.length) lines.push("none");
  for (const r of plan.rejected)
    lines.push(`- ${secTitle(r.sectionId)} \`${r.sectionId}\` (${r.n}): ${r.reason}${r.detail ? " " + JSON.stringify(r.detail) : ""}`);
  if (plan.unnamed.length) lines.push("", "## Label failures (auto-titled)", "", ...plan.unnamed.map((i) => `- ${i}`));
  return lines.join("\n") + "\n";
}

// ── loading entries ──────────────────────────────────────────────────────────

export function loadRebuildEntries(domainsRoot: string, domain: string, vectors: EntryVector[], listed?: ReadonlyMap<string, string>): RebuildEntry[] {
  const out: RebuildEntry[] = [];
  for (const v of vectors.filter((x) => x.domain === domain)) {
    const raw = readEntryFileAt(domainsRoot, domain, v.entryId);
    if (raw === null) continue;
    const { fields } = parseFrontmatter(raw);
    out.push({
      id: v.entryId,
      title: String(fields.title ?? v.entryId),
      summary: fields.summary ? String(fields.summary) : undefined,
      kind: fields.kind ? String(fields.kind) : undefined,
      maturity: fields.maturity ? String(fields.maturity) : undefined,
      vector: v.vector,
      section: listed?.get(v.entryId) || (fields.section ? String(fields.section) : undefined),
    });
  }
  return out;
}

/** Grouped entries (`group: <anchor>`) → the entry holding that anchor. A grouped entry with no holder is left out (the commit then keeps or aborts on it). */
export function loadGrouped(domainsRoot: string, domain: string): Map<string, string> {
  const out = new Map<string, string>();
  const holders = new Map<string, string>();
  const groups: Array<[string, string]> = [];
  for (const id of listEntryIdsAt(domainsRoot, domain, { skipDotFiles: true })) {
    const raw = readEntryFileAt(domainsRoot, domain, id);
    if (raw === null) continue;
    const a = anchorOf(raw);
    if (a) holders.set(a, id);
    const g = groupOf(raw);
    if (g) groups.push([id, g]);
  }
  for (const [id, g] of groups) {
    const h = holders.get(g);
    if (h) out.set(id, h);
  }
  return out;
}

// ── starting from the current tree ───────────────────────────────────────────

/** The domain's current tree as a start state: its sections, and each entry at the section its file names (if that section exists). */
export function currentTreeStart(oldSections: Section[], entries: RebuildEntry[], domain: string): RebuildState | undefined {
  const sections = oldSections.filter((s) => String(s.domain) === domain);
  if (!sections.length) return undefined;
  const ids = new Set(sections.map((s) => String(s.id)));
  const assignment = new Map<string, string>();
  for (const e of entries) if (e.section && ids.has(e.section)) assignment.set(e.id, e.section);
  return { sections: structuredClone(sections), assignment };
}

/** Entry file ids in a domain (what a plan was made from; the commit re-checks it under the lock). */
export function listEntryIds(domainsRoot: string, domain: string): string[] {
  return listEntryIdsAt(domainsRoot, domain, { skipDotFiles: true });
}

/**
 * Bootstrap helper: sections folded from the ledger have no centroids (the sections_replaced event
 * does not carry them). Recompute any empty or all-zero centroid from the subtree's entry vectors.
 */
export function fillMissingCentroids(sections: Section[], domainsRoot: string, vectors: EntryVector[]): number {
  let filled = 0;
  const missing = (c: number[] | undefined) => !c || c.every((x) => x === 0);
  for (const domain of new Set(sections.map((s) => String(s.domain)))) {
    const mine = sections.filter((s) => String(s.domain) === domain);
    if (!mine.some((s) => missing(s.centroid))) continue;
    const entries = loadRebuildEntries(
      domainsRoot,
      domain,
      vectors,
      new Map(mine.flatMap((s) => (s.entryIds ?? []).map((id): [string, string] => [id, String(s.id)]))),
    );
    const vecs = new Map<string, number[][]>();
    for (const e of entries) if (e.section) vecs.set(e.section, [...(vecs.get(e.section) ?? []), e.vector]);
    const sub = (id: string): number[][] => [...(vecs.get(id) ?? []), ...mine.filter((c) => String(c.parent) === id).flatMap((c) => sub(String(c.id)))];
    for (const s of mine) {
      if (!missing(s.centroid)) continue;
      const vs = sub(String(s.id));
      if (vs.length) {
        s.centroid = unit(meanVec(vs));
        filled++;
      }
    }
  }
  return filled;
}
