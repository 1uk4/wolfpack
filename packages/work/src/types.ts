import type { Stage, WorkKind } from "./phase.js";

/**
 * Plain WorkItem / WorkEvent shapes. The validating Zod schemas stay in
 * @wolfpack/kb (schema/work.ts) because they use kb's branded ids; this is the
 * dependency-free view. `stage` is a string: stored items may still say `archived`.
 */
export interface WorkItem {
  id: string;
  kind: WorkKind | (string & {});
  domain: string;
  title: string;
  stage: Stage | (string & {});
  assignee: string;
  area: string | null;
  summary: string | null;
  successCriteria: string | null;
  partOf: string | null;
  dependsOn: string[];
  blocks: string[];
  container: boolean;
  standing: boolean;
  /** Hidden from boards. A flag, not a stage; absent = not archived. */
  archived?: boolean;
  created: string;
  updated: string;
}

/** Common envelope of every ledger event; `type` is `work.<verb>`. */
export interface WorkEvent {
  type: string;
  id: string;
  at: string;
  by?: string;
  [field: string]: unknown;
}
