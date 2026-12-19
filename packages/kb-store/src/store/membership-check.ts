/**
 * membership-check.ts — compares the `section:` line of every entry with the `entryIds` of every section.
 * Pure: the caller supplies the entries (id + section line) and the sections. During the dual-write phase both
 * records must agree; a disagreement is a writer that updated one and not the other.
 */
export interface MembershipEntry { id: string; section: string }
export interface MembershipSection { id: string; entryIds?: string[] }

export type Disagreement =
  | { kind: "missing"; entryId: string; section: string }                    // section line names it, entryIds does not list it
  | { kind: "wrong-section"; entryId: string; section: string; listedIn: string } // listed under another section only
  | { kind: "duplicate"; entryId: string; sections: string[] }               // listed in two or more sections
  | { kind: "dangling"; entryId: string; section: string };                  // listed, but no such entry exists

export function checkMembership(entries: MembershipEntry[], sections: MembershipSection[]): Disagreement[] {
  const out: Disagreement[] = [];
  const listed = new Map<string, string[]>();
  for (const s of sections) for (const id of new Set(s.entryIds ?? [])) listed.set(id, [...(listed.get(id) ?? []), s.id]);
  const byId = new Map(entries.map((e) => [e.id, e.section]));
  for (const e of entries) {
    const where = listed.get(e.id) ?? [];
    if (where.length > 1) out.push({ kind: "duplicate", entryId: e.id, sections: where });
    else if (where.length === 0) out.push({ kind: "missing", entryId: e.id, section: e.section });
    else if (where[0] !== e.section) out.push({ kind: "wrong-section", entryId: e.id, section: e.section, listedIn: where[0]! });
  }
  for (const [id, where] of listed) if (!byId.has(id)) out.push({ kind: "dangling", entryId: id, section: where[0]! });
  return out;
}
