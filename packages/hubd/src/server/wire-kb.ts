/** KB wiring: the sweep-autonomy rebuild requester and the curator with its activity and rebuild service (moved verbatim out of createHubServer). */
import { join } from "node:path";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import { loadPlanFile } from "@wolfpack/kb-curate/librarian";
import { HubError } from "./errors.js";
import { createKbActivity } from "../services/kb/kb-activity.js";
import { createRebuildService, type RebuildService } from "../services/kb/kb-rebuild.js";
import { createRebuildRequester, PreviewBusyError } from "../services/kb/rebuild-requests.js";
import { createCurator, curatorEmbedderFactory, curatorEngineFactory, type Curator } from "../services/curator/curator.js";
import type { createKbSettingsStore } from "../services/kb/kb-settings.js";
import { createKbRevisions } from "../services/kb/kb-revisions.js";
import type { Link } from "../services/registry/link.js";
import type { createKbWriter } from "../services/kb/kb-commits.js";
import type { createEventBus } from "../services/events/events.js";
import type { createActivityDeriver } from "../services/activity/derive.js";
import { contributionsRoot } from "../ports/layout.js";
import type { HubOptions } from "../server.js";

/** Sweep autonomy: a from=current preview through the rebuild service (same path as the admin route), then a request for the owner. Never applies. */
export function createHubRebuildRequester(opts: HubOptions, d: { stopped: () => boolean; rebuild: () => RebuildService | undefined }) {
  return createRebuildRequester({
    dataDir: opts.dataDir,
    now: opts.now,
    stopped: d.stopped,
    preview: async (domain, started) => {
      if (!d.rebuild()) throw new Error("the rebuild service is not up yet");
      let jobId: string;
      try {
        ({ jobId } = d
          .rebuild()!
          .preview(domain, { from: "current", applyCrossMoves: false, approvedCrossMoves: [], allowCollapse: false, allowKmeansFallback: false }));
      } catch (e) {
        if (e instanceof HubError && e.code === "conflict") throw new PreviewBusyError(e.message);
        throw e;
      }
      started();
      for (let i = 0; i < 900; i++) {
        // up to 30 min; the preview runs in the background job, this only polls
        if (d.stopped() || !d.rebuild()) throw new Error("hub closing");
        const job = d
          .rebuild()!
          .list()
          .jobs.find((j) => j.jobId === jobId);
        if (job?.state === "failed") throw new Error(job.error ?? "preview failed");
        if (job?.state === "done" && job.planId) {
          const p = loadPlanFile(join(opts.dataDir, "rebuild-plans", `${job.planId}.json`));
          return { planId: job.planId, domain, sectionIds: p.tree.map((t) => String(t.id)), assignment: p.assignment };
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
      throw new Error("preview timed out");
    },
    notify: (r) =>
      console.log(
        `hubd: a rebuild is proposed for ${r.domain}: plan ${r.planId} (${r.sections} sections, ${r.entries} entries; over the split threshold: ${r.oversize.map((o) => `${o.id} (${o.count})`).join(", ")}). Review and apply it with POST /v1/admin/kb/rebuild/apply`,
      ),
  });
}

export interface WireCuratorDeps {
  roots: KbRoots;
  inboxRoot: string;
  receiptsRoot: string;
  kbSettings: ReturnType<typeof createKbSettingsStore>;
  revisions: ReturnType<typeof createHubRevisions>;
  bus: ReturnType<typeof createEventBus>;
  derive: ReturnType<typeof createActivityDeriver>;
  roleRefusal: (wolf: string, domain: string) => string | undefined;
  rebuildRequester: ReturnType<typeof createHubRebuildRequester>;
  /** Late: the KB writer is taken inside the start try. */
  kbWriter: () => ReturnType<typeof createKbWriter> | undefined;
  /** Called right after the curator is built and before it starts, so late readers see it at once. */
  onCurator: (c: Curator) => void;
}

export function wireCurator(opts: HubOptions, d: WireCuratorDeps) {
  const { roots, inboxRoot, receiptsRoot, bus, derive, roleRefusal } = d;
  const ownLanes = inboxRoot === contributionsRoot(opts.dataDir) && opts.receiptsRoot === undefined;
  const curatorOn = opts.curator?.enabled ?? ownLanes; // a fresh wolf lease does not decide it: each tick skips while the lease lasts
  const curator = createCurator({
    dataDir: opts.dataDir,
    roots,
    inboxRoot,
    receiptsRoot,
    commit: (a, r) => d.kbWriter()!.commit(a, r),
    exclusive: (fn) => d.kbWriter()!.exclusive(fn),
    emit: (d) => {
      bus.emit(d);
      derive.onSweep(d);
    },
    options: {
      now: opts.now,
      roleRefusal,
      ...opts.curator,
      enabled: curatorOn,
      ...(opts.curator?.enabled === undefined ? { implicitStart: true } : {}),
      getSettings: () => d.kbSettings.effective(),
      ...(opts.curator?.onSplitDue
        ? {}
        : {
            onSplitDue: (domain: string, list: { id: string; count: number }[]) =>
              opts.curator?.autoRebuildPreview === true || d.kbSettings.effective().rebuild.auto
                ? d.rebuildRequester.onSplitDue(domain, list).then(() => undefined)
                : undefined,
          }),
    },
  });
  d.onCurator(curator);
  curator.start();
  const kbActivity = createKbActivity({ roots, inboxRoot, receiptsRoot, curator, now: opts.now });
  const rebuild = createRebuildService({
    roots,
    dataDir: opts.dataDir,
    curator,
    exclusive: (fn) => d.kbWriter()!.exclusive(fn),
    scan: () => d.revisions.scan({ settle: false }),
    createEngine: curatorEngineFactory(opts.curator ?? {}),
    getEmbedder: curatorEmbedderFactory(roots, opts.curator ?? {}),
    now: opts.now,
  });
  return { curator, kbActivity, rebuild };
}

/** The KB revision recorder: its write lane is the KB writer, and each revision is pushed to the link once it exists. */
export function createHubRevisions(
  opts: HubOptions,
  d: { roots: KbRoots; kbWriter: () => ReturnType<typeof createKbWriter> | undefined; link: () => Link | undefined },
) {
  return createKbRevisions({
    dataDir: opts.dataDir,
    roots: d.roots,
    now: opts.now,
    retention: opts.kbRetention,
    settleMs: opts.kbSettleMs,
    pollMs: opts.kbPollMs,
    exclusive: (fn) => d.kbWriter()!.exclusive(fn),
    onRevision: (domain, rev, epoch) => d.link()?.pushKbChanged(domain, rev, epoch),
  });
}
