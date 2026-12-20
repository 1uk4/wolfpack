/** reorg-types — the result shape of reorg(). */
import type { RebuildPlan } from "../rebuild/rebuild.js";

export interface ReorgResult {
  splits: number;
  merges: number;
  crystallized: number;
  placements: number;
  labelsUpdated: number;
  domains: string[];
  /** Set when a full rebuild was performed */
  rebuilt?: boolean;
  /** Rebuild: the planned trees and the proposal markdown. */
  plans?: RebuildPlan[];
  proposal?: string;
}
