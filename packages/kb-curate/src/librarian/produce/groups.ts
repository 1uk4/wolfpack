/**
 * Entry groups. An entry may sit under another anchored entry (`group: <key>`,
 * ordered by `groupDate:`), as a standing feature's entry sits under its
 * initiative's. The holder (the entry anchored by the key) lists its members in
 * `## Delivered`; this keeps that list in step with the members on disk,
 * whichever of the two was written first.
 */
import { parseFrontmatter } from "@wolfpack/engine";
import { type KbRoots } from "@wolfpack/kb-store/shared";
import { deliveredBullets, setDelivered, type DeliveredBullet } from "@wolfpack/work";
import { anchorIndex, groupMembers } from "@wolfpack/kb-store/store";
import { snapshotIfChanged } from "@wolfpack/kb-store/store";
import { entryHashOf } from "@wolfpack/kb-store/store";

import { readSectionIndex, recordEntryMoves } from "@wolfpack/kb-store/store";
import { readEntryFile, writeEntryFile } from "@wolfpack/kb-store/store";

const normTitle = (t: string) => t.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Rebuild the holder's `## Delivered` list from its group members: one bullet
 * per member, in group-date order, linking the member's entry (links the
 * existing bullet already had stay). Other bullets stay above them. The file is
 * rewritten only when the list changes. Returns true when it was.
 */
export function syncDelivered(roots: KbRoots, domain: string, holderKey: string): boolean {
  const members = groupMembers(roots, domain, holderKey);
  if (members.length === 0) return false;
  const holderId = anchorIndex(roots, domain).byKey.get(holderKey);
  if (!holderId) return false;
  const md = readEntryFile(roots, domain, holderId);
  if (md === null) return false;
  // A member written before its holder sits elsewhere: it joins the holder's section.
  const listedAt = readSectionIndex(roots);
  const section = listedAt.get(holderId) || String(parseFrontmatter(md).fields.section ?? "");
  if (section) {
    const moves: Array<{ id: string; to: string }> = []; // only this call's own moves: nothing a run left in memory is written
    for (const m of members) {
      const mine = m.id === holderId ? null : readEntryFile(roots, domain, m.id);
      if (mine !== null && (listedAt.get(m.id) || String(parseFrontmatter(mine).fields.section ?? "")) !== section) {
        moves.push({ id: m.id, to: section });
      }
    }
    recordEntryMoves(roots, moves);
  }
  const { body } = parseFrontmatter(md);

  const titleOf = (id: string): string => {
    try {
      return String(parseFrontmatter(readEntryFile(roots, domain, id) ?? "").fields.title ?? id);
    } catch {
      return id;
    }
  };
  const existing = deliveredBullets(body);
  const used = new Set<DeliveredBullet>();
  const ordered: DeliveredBullet[] = members.map((m) => {
    const title = titleOf(m.id);
    const had = existing.find((b) => !used.has(b) && (b.links.includes(m.id) || normTitle(b.title) === normTitle(title)));
    if (had) used.add(had);
    return { title, links: [...new Set([...(had?.links ?? []), m.id])] };
  });
  // Bullets that are no member's stay where they were, above the members'.
  const others = existing.filter((b) => !used.has(b));
  const next = setDelivered(body, [...others, ...ordered]);
  if (next === body) return false;

  let out = md.replace(body, () => next);
  const fm = /^---\n([\s\S]*?)\n---/.exec(out)?.[1] ?? "";
  if (/^contentHash:/m.test(fm)) out = out.replace(/^contentHash: .*$/m, `contentHash: ${entryHashOf(out)}`);
  if (out === md) return false;
  snapshotIfChanged(roots, domain, holderId, md, out);
  writeEntryFile(roots, domain, holderId, out);
  return true;
}
