/** rebuild-label — the top-down, sibling-aware label pass (labelTree) shared by the rebuild and the sweep split, plus its helpers. */
import { SECTION_TREE } from "@wolfpack/engine";
import type { Section } from "@wolfpack/kb-core/knowledge";
import { type SectionMember } from "../sweep/summarize.js";
import { restatesParent, type TreeRules } from "../tree/tree-rules.js";
import type { RebuildEntry, Namer, RebuildPlan } from "./rebuild-types.js";
import type { Tree } from "./rebuild-tree.js";

/** Members of a section removed from the tree go back to `parent` as direct entries. */
export function foldBack(plan: LabelPlan, t: Tree, parent: Section, k: Section): void {
  for (const id of t.descendantIds(String(k.id))) {
    for (const [e, s] of plan.state.assignment) if (s === id) plan.state.assignment.set(e, String(parent.id));
    t.remove(id);
    plan.splitChildren.delete(id);
    plan.reused.delete(id);
    plan.labelKept.delete(id);
    plan.noSubject.delete(id);
  }
}

/** Only for sections that already exist (reused): a new section without a real name is not split off. */
function fallbackTitle(m: SectionMember[]): string {
  return m
    .slice(0, 3)
    .map((x) => {
      const s = x.title.split(":")[0].split("—")[0].trim();
      return s.length > 40 ? s.slice(0, 37) + "..." : s;
    })
    .join(", ");
}

/** The parts of a RebuildPlan the labelling pass reads and writes (labelNewSections builds just these for a sweep split). */
export type LabelPlan = Pick<
  RebuildPlan,
  "domain" | "state" | "rejected" | "leftovers" | "splitChildren" | "unnamed" | "reused" | "noSubject" | "labelKept" | "initialTitles"
>;

export async function labelTree(
  plan: LabelPlan,
  t: Tree,
  byEntry: Map<string, RebuildEntry>,
  namer: Namer,
  rules: TreeRules,
  notify?: (m: string) => void,
): Promise<void> {
  const maxDepth = Math.max(0, ...plan.state.sections.map((s) => s.depth));
  const info = (e: string): SectionMember => ({ title: byEntry.get(e)!.title, summary: byEntry.get(e)!.summary });
  const sample = (sec: Section): SectionMember[] => {
    const id = String(sec.id);
    const own = t.direct(id);
    const kids = t.kids(id);
    if (!kids.length) return own.slice(0, 12).map(info);
    const out = own.slice(0, 3).map(info);
    const weights = kids.map((k) => Math.max(1, t.subtree(String(k.id)).length));
    const total = weights.reduce((a, b) => a + b, 0);
    kids.forEach((k, i) => {
      const quota = Math.max(1, Math.round((weights[i] / total) * 10));
      out.push(...t.subtree(String(k.id)).slice(0, quota).map(info));
    });
    return out;
  };

  async function labelGroup(sibs: Section[], parent: Section | null): Promise<void> {
    const done: string[] = [];
    const ask = async (sec: Section, forbidden?: string[]) => {
      const members = sample(sec);
      await new Promise<void>((r) => setImmediate(r));
      plan.noSubject.delete(String(sec.id));
      try {
        if (sec.depth > SECTION_TREE.llmNamingMaxDepth) throw new Error("auto");
        const r = await namer({
          members,
          depth: sec.depth,
          maxDepth,
          domain: plan.domain,
          parentTitle: parent?.title,
          siblingSummaries: done.slice(),
          forbidden,
          fixedTitle: forbidden ? undefined : plan.initialTitles.get(String(sec.id)),
        });
        sec.title = r.title.trim() || fallbackTitle(members);
        if (!r.title.trim()) plan.noSubject.add(String(sec.id));
        sec.summary = r.summary;
      } catch (err) {
        sec.title = fallbackTitle(members);
        plan.noSubject.add(String(sec.id));
        if ((err as Error).message !== "auto") {
          plan.unnamed.push(String(sec.id));
          notify?.(`label failed for ${sec.id}: ${(err as Error).message}`);
        }
      }
      sec.dirty = false;
      sec.memberCountAtLastLabel = sec.memberCount;
    };
    for (const sec of sibs) {
      if (!plan.labelKept.has(String(sec.id))) await ask(sec);
      done.push(sec.summary || sec.title);
    }
    // A split child whose label restates the parent is re-asked once with the parent's title forbidden;
    // if it still restates, only that child folds back. A split child the namer could not name (no subject) folds back too.
    // If fewer than three split children would remain, all of them fold.
    if (parent) {
      const splitKids = sibs.filter((s) => plan.splitChildren.get(String(s.id)) === String(parent.id));
      const bad: Section[] = [];
      const reasonOf = new Map<string, string>();
      for (const k of splitKids) {
        if (plan.noSubject.has(String(k.id))) {
          notify?.(`split child ${k.id} has no subject (the namer failed); folding it back`);
          bad.push(k);
          reasonOf.set(String(k.id), "child-has-no-subject");
          continue;
        }
        if (!restatesParent(k.title, parent.title, rules)) continue;
        notify?.(`label "${k.title}" restates parent "${parent.title}"; asking again`);
        const first = k.title;
        plan.labelKept.delete(String(k.id));
        await ask(k, [parent.title, first]);
        if (plan.noSubject.has(String(k.id))) {
          bad.push(k);
          reasonOf.set(String(k.id), "child-has-no-subject");
        } else if (restatesParent(k.title, parent.title, rules)) {
          notify?.(`split rejected for ${k.id}: "${k.title}" still restates "${parent.title}"`);
          bad.push(k);
        }
      }
      if (bad.length) {
        const fold = splitKids.length - bad.length >= SECTION_TREE.minCoherentGroups ? bad : splitKids;
        for (const k of fold) {
          const reason = reasonOf.get(String(k.id)) ?? (bad.includes(k) ? "child-label-restates-parent" : "too-few-children-left");
          foldBack(plan, t, parent, k);
          plan.rejected.push({
            sectionId: String(parent.id),
            n: t.subtree(String(parent.id)).length,
            reason,
            detail: { parent: parent.title, child: k.title },
          });
        }
        if (fold === splitKids) plan.leftovers.delete(String(parent.id));
        t.normalize();
        sibs = sibs.filter((s) => !fold.includes(s));
      }
    }
    for (const sec of sibs) {
      const kids = t.kids(String(sec.id));
      if (kids.length) await labelGroup(kids, sec);
    }
  }
  await labelGroup(
    t.st.sections.filter((s) => s.parent === null),
    null,
  );
}

export function rootTitleId(plan: LabelPlan, id: string): string {
  let cur = plan.state.sections.find((s) => String(s.id) === id);
  for (let g = 0; cur && cur.parent && g < 64; g++) cur = plan.state.sections.find((s) => String(s.id) === String(cur!.parent));
  return cur ? String(cur.id) : id;
}
