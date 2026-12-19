/** store/rebuild-types — the part of a rebuild plan the store's commit reads. curate's RebuildPlan is assignable to it. */
import type { Section } from "@wolfpack/kb-core/knowledge";

export interface RebuildCommitPlan {
  domain: string;
  state: {
    sections: Section[];
    /** entryId → the section that holds it directly. */
    assignment: Map<string, string>;
  };
  /** Grouped (`group:`) entries → the holder entry whose section they follow. */
  grouped: Map<string, string>;
  /** The entry files the plan was made from (must match the directory at commit). */
  fileIds?: string[];
  /** Section count of the tree being replaced (for the collapse guard). */
  oldSectionCount?: number;
}
