/** Per-domain KB revision log: directory name under the hub data dir and retention defaults (hubd kb-revisions.ts). */
export const KB_REV_DIR = "kb-rev";

export interface KbRetention {
  days: number;
  maxChanges: number;
}
export const DEFAULT_RETENTION: KbRetention = { days: 30, maxChanges: 10_000 };
