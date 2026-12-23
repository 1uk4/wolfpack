/**
 * Sweep autonomy (work-wolfpack-122GUvd): when the sweep reports sections over the split threshold, the curator asks for a
 * from=current rebuild PREVIEW of that domain (the same service as POST /v1/admin/kb/rebuild/preview), and files a request for
 * the owner when the plan is new. A plan is never applied here.
 *
 * The approvals store (work-approvals.ts) only knows graduate / archive / reassign and every request needs a work item, so a
 * rebuild request is recorded in `<dataDir>/ledger/rebuild-requests.json` and announced through `notify`; the owner applies the
 * plan with the existing apply route (`planId`). The same file holds the 24h per-domain preview rate limit.
 *
 * PLAN HASH: sha256 over the plan's sorted section ids and its entry->section assignments sorted by entry id.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { createSyncFilePort, type SyncFilePort } from "../../ports/sync-files.js";

const REBUILD_PREVIEW_INTERVAL_MS = 24 * 60 * 60 * 1000;

export const rebuildRequestsFile = (dataDir: string): string => join(dataDir, "ledger", "rebuild-requests.json");

export interface PlanSummary {
  planId: string;
  domain: string;
  sectionIds: string[];
  assignment: Array<[string, string]>;
}
export interface RebuildRequest {
  hash: string;
  domain: string;
  planId: string;
  sections: number;
  entries: number;
  oversize: { id: string; count: number }[];
  filedAt: string;
}

interface Store {
  lastPreview: Record<string, string>;
  requests: RebuildRequest[];
}

/** Hash of a plan's shape: sorted section ids plus entry->section assignments. */
export function planHash(p: Pick<PlanSummary, "sectionIds" | "assignment">): string {
  const secs = [...p.sectionIds].sort();
  const asg = [...p.assignment].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([e, s]) => `${e}>${s}`);
  return createHash("sha256")
    .update(JSON.stringify([secs, asg]))
    .digest("hex");
}

export interface RebuildRequesterDeps {
  dataDir: string;
  /** Run a from=current preview and return the plan (the server wires the rebuild service). Call `started` once the job is running; throw PreviewBusyError when another preview of the domain is running; throw on failure. */
  preview: (domain: string, started: () => void) => Promise<PlanSummary>;
  /** True once the hub is closing: the caller stops waiting. */
  stopped?: () => boolean;
  /** Announce a newly filed request to the owner. */
  notify: (req: RebuildRequest) => void | Promise<void>;
  now?: () => number;
  log?: (m: string) => void;
  /** The disk port (default: the real one). */
  files?: SyncFilePort;
}

/** Another preview of the domain is already running: not a failure, and it does not use up the day's preview. */
export class PreviewBusyError extends Error {}

export function createRebuildRequester(d: RebuildRequesterDeps) {
  const file = rebuildRequestsFile(d.dataDir);
  const files = d.files ?? createSyncFilePort();
  const now = d.now ?? Date.now;
  const log = d.log ?? ((m: string) => console.log(`[rebuild-requests] ${m}`));
  const running = new Set<string>();
  const load = (): Store => {
    try {
      const text = files.read(file);
      if (text !== undefined) {
        const p = JSON.parse(text) as Partial<Store>;
        return { lastPreview: p.lastPreview ?? {}, requests: p.requests ?? [] };
      }
    } catch (e) {
      log(`${file} is unreadable (${e instanceof Error ? e.message : String(e)}); starting with an empty record`);
    }
    return { lastPreview: {}, requests: [] };
  };
  const save = (s: Store): void => {
    files.writeViaPidTmp(file, JSON.stringify(s, null, 1));
  };

  return {
    /** Called by the curator after a sweep finished. Never throws. Returns what happened (for tests and logs). */
    async onSplitDue(domain: string, oversize: { id: string; count: number }[]): Promise<"rate-limited" | "busy" | "duplicate" | "filed" | "failed"> {
      if (running.has(domain)) return "busy";
      const s = load();
      const last = s.lastPreview[domain] ? Date.parse(s.lastPreview[domain]) : 0;
      if (now() - last < REBUILD_PREVIEW_INTERVAL_MS) return "rate-limited";
      running.add(domain);
      try {
        // Stamped only once the preview job has started (a failing one still counts: a broken domain is not retried every sweep).
        const plan = await d.preview(domain, () => {
          s.lastPreview[domain] = new Date(now()).toISOString();
          save(s);
        });
        const hash = planHash(plan);
        const cur = load();
        if (cur.requests.some((r) => r.hash === hash)) return "duplicate";
        const req: RebuildRequest = {
          hash,
          domain,
          planId: plan.planId,
          sections: plan.sectionIds.length,
          entries: plan.assignment.length,
          oversize,
          filedAt: new Date(now()).toISOString(),
        };
        save({ ...cur, requests: [...cur.requests, req] });
        await d.notify(req);
        return "filed";
      } catch (e) {
        if (e instanceof PreviewBusyError) return "busy";
        log(`preview for ${domain} failed: ${e instanceof Error ? e.message : String(e)}`);
        return "failed";
      } finally {
        running.delete(domain);
      }
    },
  };
}
