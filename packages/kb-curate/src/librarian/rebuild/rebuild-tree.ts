// split from rebuild.ts: pure move, no logic change.
import type { Section, SectionId, DomainId } from "@wolfpack/kb-core/knowledge";
import { hashSectionId, unit, meanVec } from "../tree/tree-rules.js";
import { RebuildState } from "./rebuild-types.js";

// ── tree helpers (state only) ────────────────────────────────────────────────

const today = () => new Date().toISOString().split("T")[0];

export class Tree {
  byId = new Map<string, Section>();
  constructor(
    public st: RebuildState,
    public vec: Map<string, number[]>,
    public domain: string,
    public grouped: Set<string> = new Set(),
  ) {}

  private counts(): Map<string, number> {
    const c = new Map<string, number>();
    for (const [e, s] of this.st.assignment) if (!this.grouped.has(e)) c.set(s, (c.get(s) ?? 0) + 1);
    return c;
  }

  kids(id: string): Section[] {
    return this.st.sections.filter((s) => String(s.parent) === id);
  }
  direct(id: string): string[] {
    const out: string[] = [];
    for (const [e, s] of this.st.assignment) if (s === id && !this.grouped.has(e)) out.push(e);
    return out.sort();
  }
  subtree(id: string): string[] {
    const out = this.direct(id);
    for (const k of this.kids(id)) out.push(...this.subtree(String(k.id)));
    return out;
  }
  descendantIds(id: string): string[] {
    const out = [id];
    for (const k of this.kids(id)) out.push(...this.descendantIds(String(k.id)));
    return out;
  }
  /** The top-level section above (or equal to) a section. */
  rootOf(id: string): string {
    let cur = this.st.sections.find((s) => String(s.id) === id);
    for (let g = 0; cur && cur.parent && g < 64; g++) cur = this.st.sections.find((s) => String(s.id) === String(cur!.parent));
    return cur ? String(cur.id) : id;
  }
  remove(id: string): void {
    this.st.sections = this.st.sections.filter((s) => String(s.id) !== id);
  }

  /** Re-derive childIds, depth, counts and centroids from parent pointers + assignment; drop empty leaves. */
  normalize(): void {
    let changed = true;
    while (changed) {
      changed = false;
      const counts = this.counts();
      const parents = new Set(this.st.sections.map((s) => String(s.parent)));
      const before = this.st.sections.length;
      this.st.sections = this.st.sections.filter((s) => (counts.get(String(s.id)) ?? 0) > 0 || parents.has(String(s.id)));
      if (this.st.sections.length !== before) changed = true;
    }
    const ids = new Set(this.st.sections.map((s) => String(s.id)));
    for (const s of this.st.sections) if (s.parent && !ids.has(String(s.parent))) s.parent = null; // orphaned by a removal
    const order = new Map(this.st.sections.map((s, i) => [String(s.id), i]));
    for (const s of this.st.sections) {
      const prev = s.childIds.map(String);
      const now = this.kids(String(s.id)).map((k) => String(k.id));
      s.childIds = [
        ...prev.filter((c) => now.includes(c)),
        ...now.filter((c) => !prev.includes(c)).sort((a, b) => order.get(a)! - order.get(b)!),
      ] as SectionId[];
    }
    const setDepth = (id: string | null, d: number) => {
      for (const s of this.st.sections.filter((x) => (x.parent ? String(x.parent) : null) === id)) {
        s.depth = d;
        setDepth(String(s.id), d + 1);
      }
    };
    setDepth(null, 0);
    const counts = this.counts();
    for (const s of this.st.sections) {
      s.memberCount = counts.get(String(s.id)) ?? 0;
      const vs = this.subtree(String(s.id))
        .map((e) => this.vec.get(e))
        .filter(Boolean) as number[][];
      if (vs.length) s.centroid = unit(meanVec(vs));
    }
  }

  newSection(parent: Section | null, memberIds: string[], extraSalt = ""): Section {
    let id = hashSectionId(this.domain, memberIds.length ? memberIds : [extraSalt]);
    for (let i = 0; this.st.sections.some((s) => String(s.id) === id); i++) id = hashSectionId(this.domain, [...memberIds, `~${i}`]);
    const d = today();
    const sec = {
      id: id as unknown as SectionId,
      domain: this.domain as unknown as DomainId,
      parent: parent ? parent.id : null,
      depth: parent ? parent.depth + 1 : 0,
      label: id.slice(-7),
      title: "",
      centroid: [],
      memberCount: 0,
      childIds: [],
      summary: "",
      summaryHash: "",
      dirty: true,
      memberCountAtLastLabel: 0,
      created: d,
      updated: d,
    } as unknown as Section;
    this.st.sections.push(sec);
    return sec;
  }
}
