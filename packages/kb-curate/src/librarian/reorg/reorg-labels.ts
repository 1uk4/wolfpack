// split from reorg.ts: pure move, no logic change.
import { parseFrontmatter } from "@wolfpack/engine";
import type { Engine } from "@wolfpack/engine";
import type { Section, SectionId } from "@wolfpack/kb-core/knowledge";
import { listEntryIdsIn, readEntryFileIn } from "@wolfpack/kb-store/store";
import { labelSection, sectionSummary, type SectionMember } from "../sweep/summarize.js";
import { entriesPointingAt, writeEntrySection, secOf } from "./reorg-disk.js";

/**
 * Collapse single-child chains at ANY depth: a section with 0 direct entries
 * and exactly 1 child adds no navigational value. Promote the child in place
 * (child inherits the chain-link's parent and depth, cascading down).
 *
 * Multi-child wrappers (0 direct + ≥2 children) are LEGITIMATE grouping nodes
 * from post-split and are kept. If a multi-child wrapper is dominated by one
 * child, promoteDominantChildren handles that separately.
 */
export function collapseSingleChildChains(
  sections: Section[],
  domain: string,
  eDir: string,
  notify?: (msg: string) => void,
  dryRun?: boolean,
): Section[] {
  let out = sections;
  let collapsed = true;
  while (collapsed) {
    collapsed = false;
    for (const sec of out) {
      if (String(sec.domain) !== domain) continue;
      const actualChildren = out.filter((s) => s.parent === sec.id);
      if (actualChildren.length !== 1) continue;
      const only = actualChildren[0];

      // Verify-and-reassign: in-memory state says sec has 0 members and 1
      // child, but if any entries physically point at it on disk (stale
      // memberCount from an upstream mutation whose writeEntrySection may
      // have been dropped), reassign them to the only child before deleting.
      // With fix-1 to writeEntrySection this should never fire — but is kept
      // as a belt-and-suspenders invariant.
      const strays = entriesPointingAt(eDir, sec.id);
      if (strays.length > 0) {
        notify?.(`    reassigning ${strays.length} stray entries from chain-link "${sec.id}" → "${only.id}"`);
        for (const eid of strays) writeEntrySection(eDir, eid, only.id, dryRun);
        only.memberCount += strays.length;
        only.dirty = true;
      }
      only.parent = sec.parent;
      only.depth = sec.depth;
      const fixDepth = (parentId: SectionId, d: number): void => {
        for (const s of out) {
          if (s.parent === parentId) {
            s.depth = d;
            fixDepth(s.id, d + 1);
          }
        }
      };
      fixDepth(only.id, only.depth + 1);
      if (sec.parent) {
        const parent = out.find((s) => s.id === sec.parent);
        if (parent) {
          parent.childIds = parent.childIds.filter((c) => c !== sec.id);
          if (!parent.childIds.includes(only.id)) parent.childIds.push(only.id);
          parent.dirty = true;
        }
      }
      out = out.filter((s) => s.id !== sec.id);
      notify?.(`  collapse: single-child chain "${sec.title || sec.id}" at depth ${sec.depth}`);
      collapsed = true;
      break;
    }
  }
  return out;
}

/**
 * Read all `.md` entries from a directory and return title+summary pairs for
 * those whose `section:` frontmatter matches `sectionId`.
 */
export function readDirectMembersFromDisk(
  eDir: string,
  sectionId: SectionId | string,
): SectionMember[] {
  const members: SectionMember[] = [];
  for (const id of listEntryIdsIn(eDir)) {
    const raw = readEntryFileIn(eDir, id);
    if (raw === null) continue;
    const { fields } = parseFrontmatter(raw);
    if (fields.group) continue; // grouped entries do not describe their section
    if (secOf(id, fields) === String(sectionId)) {
      members.push({
        title: String(fields.title ?? id),
        summary: fields.summary ? String(fields.summary) : undefined });
    }
  }
  return members;
}

/**
 * Run the LLM naming oracle for a single section and apply the result.
 * Returns true on success, false on exception. Caller is responsible for
 * the dry-run short-circuit, depth-cap guard, and any member collection.
 */
export async function llmLabelSection(args: {
  engine: Engine;
  sec: Section;
  memberInfo: SectionMember[];
  sections: Section[];
  domain: string;
  withContext: boolean;
  touchUpdated: boolean;
  bubbleUp: boolean;
  logPrefix?: string;
  notify?: (msg: string) => void;
}): Promise<boolean> {
  const { engine, sec, memberInfo, sections, domain, notify } = args;
  const prefix = args.logPrefix ?? "labeled";
  const maxTreeDepth = Math.max(
    ...sections.filter((s) => s.domain === domain).map((s) => s.depth),
    0,
  );
  try {
    sec.summary = await sectionSummary(engine, memberInfo, {
      depth: sec.depth,
      maxDepth: maxTreeDepth });
    const labelOpts: {
      sampleTitles: string[];
      depth: number;
      maxDepth: number;
      parentTitle?: string;
      siblingSummaries?: string[];
      domain?: string;
    } = {
      sampleTitles: memberInfo.map((m) => m.title),
      depth: sec.depth,
      maxDepth: maxTreeDepth,
      domain };
    if (args.withContext) {
      const parent = sec.parent ? sections.find((s) => s.id === sec.parent) : null;
      labelOpts.parentTitle = parent?.title;
      labelOpts.siblingSummaries = sections
        .filter((s) => s.parent === sec.parent && s.id !== sec.id && s.domain === domain)
        .map((s) => s.summary);
    }
    sec.title = await labelSection(engine, sec.summary, labelOpts);
    sec.dirty = false;
    (sec as any).memberCountAtLastLabel = sec.memberCount;
    if (args.touchUpdated) {
      sec.updated = new Date().toISOString().split("T")[0] as any;
    }
    if (args.bubbleUp && sec.parent) {
      const parentSec = sections.find((s) => s.id === sec.parent);
      if (parentSec && !parentSec.dirty) parentSec.dirty = true;
    }
    notify?.(`  ${prefix}: ${sec.id} → "${sec.title}"`);
    return true;
  } catch (e) {
    notify?.(`  ${prefix} failed: ${sec.id}: ${e}`);
    return false;
  }
}

