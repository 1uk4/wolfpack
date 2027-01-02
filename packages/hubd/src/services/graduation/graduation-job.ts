/**
 * The graduation job on the hub (F7-9, decision 0069 "F7-9"; design 01 "Graduation on the hub").
 *
 *   preview   `start()` checks the item (exists, ready, assignee not busy) and returns a job id at once. The job runs on a one-at-a-time lane
 *             (a promise chain here, and the curator paused while the model call runs, so a sweep and a graduation never share the 1-CPU host).
 *             It reads the item and its Record, optionally asks the assignee's machine to flush its observation pool first, distills on the hub's
 *             `graduation` model tier under the per-graduation `maxCostUsd` cap, and stores the preview with an expiry in `<dataDir>/graduation/<id>.json`.
 *   write     The work write queue is never held: reads are plain file reads, the model call is awaited outside any queue, and the result is stored
 *             by one atomic file write. Confirming (a different request) takes the write queue for its short ledger writes only.
 *   status    one resource: none | running | preview_ready (with `expiresAt`) | graduated | error.
 *
 * The model call lives here, not in memory's graduate module: that module keeps the pure helpers (input, assembly, readiness).
 */
import { randomBytes } from "node:crypto";
import { createTextFilePort, type TextFilePort } from "../../ports/text-file.js";
import { join } from "node:path";
import { createLibrarianEngine } from "@wolfpack/kb-curate/librarian";
import { createKbPort } from "@wolfpack/kb-read/client";
import { type WorkItem } from "@wolfpack/kb-core";
import { resolveWorkItem } from "@wolfpack/kb-store/client";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import { loadModelTable, type Engine } from "@wolfpack/engine";
import {
  assembleGraduationPreview,
  tidyRecord,
  distillTopic,
  existingFor,
  extractRecord,
  stripSources,
  graduationDistillInput,
  graduationExistingQuery,
  readinessOf,
} from "@wolfpack/memory";
import {
  ErrorCodeSchema,
  GraduationPreviewSchema,
  type ErrorCode,
  type FlushWorkObservationsResponse,
  type GraduationObservations,
  type GraduationPreview,
  type GraduationResult,
  type GraduationStatus,
  type KbSettingsValues,
  type WorkObservation,
} from "@wolfpack/protocol";
import { HubError } from "../../server/errors.js";
import { loadMergedWorkState, readWorkRecordFor } from "../work/work-reads.js";
import { workRecordHash } from "../work/work-writes.js";
import type { PendingTidy } from "../work/work-approvals.js";

/** A stored preview stops being confirmable after this long (the wolf-side preview used the same 6 hours). */
const GRADUATION_PREVIEW_TTL_MS = 6 * 60 * 60 * 1000;
const OBSERVATION_LINES = 20;
const OBSERVATION_CHARS = 300;

class CostCapError extends Error {
  readonly code: ErrorCode = "cost_cap_exceeded";
  constructor(spent: number, cap: number) {
    super(`this graduation's model calls cost $${spent.toFixed(2)}, over the $${cap.toFixed(2)} cap (kb settings graduation.maxCostUsd); nothing was stored`);
  }
}

/** The engine for one graduation, wrapped so the calls stop at `cap` dollars: refuses a call once spent, and aborts when a call overshoots. Spend is read from the engine's own usage records. */
function withCostCap(engine: Engine, cap: number): Engine {
  const spent = () => engine.usage.getRecords().reduce((n, r) => n + (r.costUsd ?? 0), 0);
  const base = spent(); // an injected engine may carry earlier calls: only this graduation's count
  return {
    ...engine,
    usage: engine.usage,
    call: async (...args: Parameters<Engine["call"]>) => {
      if (spent() - base >= cap) throw new CostCapError(spent() - base, cap);
      const out = await engine.call(...args);
      if (spent() - base > cap) throw new CostCapError(spent() - base, cap);
      return out;
    },
  } as Engine;
}

/** The real engine on the `graduation` tier: the librarian engine built on the model table, with the chosen tier standing in for `smart` (the tier distill reads). */
export function graduationEngine(tier: KbSettingsValues["graduation"]["tier"], modelsFile?: string): Engine {
  const table = loadModelTable(modelsFile ? { file: modelsFile } : {}).table;
  return createLibrarianEngine({ ...table, tiers: { ...table.tiers, smart: table.tiers[tier] } });
}

interface StoredRow {
  jobId: string;
  state: "preview_ready" | "graduated" | "error";
  preview?: GraduationPreview;
  /** The tidied Record held with the preview (F9d): written only at the owner's confirm, by the guarded replace. */
  tidy?: PendingTidy;
  expiresAt?: string;
  warnings?: string[];
  result?: GraduationResult;
  error?: {
    kind: "preview" | "confirm";
    code: ErrorCode;
    message: string;
    /** Set by a confirm that graduated but could not archive: the preview is kept and the next confirm resumes. */ pendingArchive?: true;
  };
}

export interface GraduationJobsDeps {
  /** The disk access (default: the real text file port). */
  files?: TextFilePort;
  roots: KbRoots;
  dataDir: string;
  now: () => Date;
  settings: () => KbSettingsValues["graduation"];
  /** The engine for a tier (a fresh one per job). */
  engine: (tier: KbSettingsValues["graduation"]["tier"]) => Engine;
  /** Take the curator's lane for the model call; resolves to the release function. */
  lane: () => Promise<() => void>;
  /** Ask the assignee's machine whether its live thread on the item runs. Never rejects: offline, unsupported or silent is `{busy:false, warning}`. */
  busy: (itemId: string, assignee: string) => Promise<{ busy: boolean; reason?: string; warning?: string }>;
  /** Drain the assignee's pool into the hub store (observations.flush, 30 s). */
  flush: (itemId: string) => Promise<FlushWorkObservationsResponse>;
  observations: { read(itemId: string): Promise<{ observations: WorkObservation[]; pending: number | null }> };
  ttlMs?: number;
  /** Called once when a preview job ends (stored preview or stored error). Cheap and sync: it only emits an event. */
  onSettled?: (itemId: string, status: "preview_ready" | "error") => void;
  /** Hard cap on jobs running plus waiting; a start over it is refused 429 rate_limited. Default 100: overflow normally just waits its turn. */
  maxQueued?: number;
  /** Clear the hub's observation pool for these items after a graduation. */
  clearObservations?: (itemIds: string[]) => Promise<void>;
}

const GRADUATION_MAX_QUEUED_DEFAULT = 100;

export function createGraduationJobs(d: GraduationJobsDeps) {
  const files = d.files ?? createTextFilePort();
  const dir = join(d.dataDir, "graduation");
  const file = (id: string) => join(dir, `${id}.json`);
  const ttl = d.ttlMs ?? GRADUATION_PREVIEW_TTL_MS;
  const maxQueued = Math.max(1, d.maxQueued ?? GRADUATION_MAX_QUEUED_DEFAULT);
  const running = new Map<string, { jobId: string; startedAt: string }>();
  /** Items whose stored preview a confirm has taken and not yet finished: the take is atomic (checked and set with no await between). */
  const confirming = new Set<string>();
  /** Waiting jobs start in order as running ones finish; `concurrency` (KB graduation settings, default 1) jobs run at once. */
  let active = 0;
  const waiting: Array<() => void> = [];
  const slot = async (): Promise<void> => {
    const limit = Math.max(1, d.settings().concurrency ?? 1);
    if (active < limit) {
      active++;
      return;
    }
    await new Promise<void>((r) => waiting.push(r));
  };
  const freeSlot = () => {
    const next = waiting.shift();
    if (next) next(); // the slot passes straight to the next waiting job
    else active--;
  };

  const settle = (id: string, status: "preview_ready" | "error") => {
    try {
      d.onSettled?.(id, status);
    } catch {
      /* an event must never fail the job */
    }
  };
  const load = async (id: string): Promise<StoredRow | undefined> => {
    try {
      return JSON.parse((await files.read(file(id))) ?? "") as StoredRow;
    } catch {
      return undefined;
    }
  };
  const save = async (id: string, row: StoredRow) => {
    await files.ensureDir(dir);
    await files.writeAtomic(file(id), JSON.stringify(row));
  };
  /** Delete every stored preview past its expiry (the lazy delete in status() alone leaves rows nobody asks about). */
  const sweepExpired = async () => {
    const names = await files.list(dir);
    for (const n of names) {
      if (!n.endsWith(".json")) continue;
      const id = n.slice(0, -5);
      if (running.has(id) || confirming.has(id)) continue;
      const row = await load(id);
      if (row?.state === "preview_ready" && row.expiresAt && Date.parse(row.expiresAt) <= d.now().getTime()) await files.remove(file(id));
      // A pending-archive error row is moot once the item is gone, or graduated and archived.
      else if (row?.state === "error" && row.error?.pendingArchive) {
        const it = itemNow(id);
        if (!it || isDone(it)) await files.remove(file(id));
      }
    }
  };
  const domainOf = (id: string) => /^work-([a-z0-9]+)-/.exec(id)?.[1];
  const scope = (id: string): { item: WorkItem; all: WorkItem[] } => {
    const domain = domainOf(id);
    const state = domain ? loadMergedWorkState(d.roots, domain) : undefined;
    const item = state?.get(id) as WorkItem | undefined;
    if (!state || !item) throw new HubError("not_found", `no work item ${id}`);
    return { item, all: [...state.values()] as WorkItem[] };
  };
  /** The item's document as graduation reads it: the plan and the Record (the hub keeps no other body). */
  const bodyOf = (item: WorkItem, tidiedSection?: string): string => {
    const rec = readWorkRecordFor(d.roots, item.id as string);
    return [`# ${item.title}`, rec?.plan ?? "", tidiedSection ?? extractRecord(resolveWorkItem(d.roots, item.domain as string, item.id as string)?.body ?? "")]
      .filter(Boolean)
      .join("\n\n");
  };
  const descendantIds = (item: WorkItem, all: WorkItem[]): WorkItem[] => {
    const out: WorkItem[] = [];
    const walk = (i: WorkItem) => {
      out.push(i);
      for (const c of all.filter((x) => x.partOf === i.id)) walk(c);
    };
    walk(item);
    return out;
  };

  /** The item as it is now, or undefined when it is gone. */
  const itemNow = (id: string): WorkItem | undefined => {
    try {
      return scope(id).item;
    } catch {
      return undefined;
    }
  };
  const isDone = (i: WorkItem | undefined) => !!i && !!(i as { graduated?: unknown }).graduated && (i as { archived?: unknown }).archived === true;

  async function run(itemId: string, jobId: string, o: { flush: boolean; warnings: string[] }): Promise<void> {
    const warnings = [...o.warnings];
    try {
      if (o.flush) {
        const f = await d
          .flush(itemId)
          .catch((e: unknown) => ({ flushed: 0, stored: 0, warning: { code: "flush_failed" as const, message: (e as Error).message, pending: null } }));
        if (f.warning) warnings.push(`${f.warning.message}${f.warning.pending ? ` (${f.warning.pending} observations pending on the wolf)` : ""}`);
      }
      const { item, all } = scope(itemId); // read after the flush: the Record is whatever it is now
      const ready = readinessOf(item, all);
      if (!ready.ready) throw new HubError("not_ready", `${item.title} is not ready to graduate${ready.reason ? `: ${ready.reason}` : ""}`);
      const cfg = d.settings();
      const capped = withCostCap(d.engine(cfg.tier), cfg.maxCostUsd); // one cap for the whole job: tidy and distill count together
      const spent = () => capped.usage.getRecords().reduce((n, r) => n + (r.costUsd ?? 0), 0);
      const spent0 = spent();
      const tokens = () => capped.usage.getRecords().reduce((n, r) => n + (r.inputTokens ?? 0) + (r.outputTokens ?? 0), 0);
      const tokens0 = tokens();
      // Tidy first (F9d): the distill reads the tidied Record. Held with the preview; nothing is written until the owner confirms.
      const plainBody = bodyOf(item);
      const recordBefore = readWorkRecordFor(d.roots, itemId)?.record ?? "";
      const recordHash = workRecordHash(d.roots, itemId);
      const tidyRelease = await d.lane();
      let tidied;
      try {
        tidied = await tidyRecord({ itemId, title: item.title as string, body: plainBody, engine: capped, src: "hub", now: d.now });
      } finally {
        tidyRelease();
      }
      const tidyUsd = spent() - spent0;
      const tidyTokens = tokens() - tokens0;
      const tidyHeld = tidied.status === "tidied" && recordHash !== undefined;
      const tidiedRecord = tidied.status === "tidied" ? tidied.record : undefined;
      const rawBody = tidiedRecord !== undefined && tidyHeld ? bodyOf(item, tidiedRecord) : plainBody;
      const today = d.now().toISOString().slice(0, 10);
      const req = graduationDistillInput({ item, all, rawBody, roots: d.roots, today });
      // The hub's observation store feeds the summary: what the wolf pushed about this item and its tasks, newest last.
      const stored = await d.observations.read(itemId);
      const ids = new Set(descendantIds(item, all).map((i) => i.id as string));
      const obs = stored.observations.filter((x) => x.work && ids.has(x.work));
      if (obs.length) {
        req.distill.body += `\n\nOBSERVATIONS (pending, not yet in the Record):\n${obs
          .slice(-OBSERVATION_LINES)
          .map((x) => `- ${x.content.replace(/\s+/g, " ").slice(0, OBSERVATION_CHARS)}`)
          .join("\n")}`;
      }
      const kb = createKbPort({ roots: d.roots });
      const existing = await existingFor(kb, item.domain as string, graduationExistingQuery(item, req.graduation.text));
      let distilled;
      // One at a time: `run` starts only after the earlier job (the `lane` chain in `start`), and never waits for a write.
      const release = await d.lane(); // the curator's lane: no sweep tick runs while the model call does
      try {
        distilled = await distillTopic(capped, { ...req.distill, ...(existing.length ? { existing } : {}) }, kb);
      } finally {
        release();
      }
      const preview = assembleGraduationPreview({ item, all, rawBody, req, r: distilled, roots: d.roots, folded: 0 });
      const withReady = GraduationPreviewSchema.parse({ ...preview, foldedObservations: obs.length, readiness: { ready: true } });
      const record =
        tidied.status === "tidied"
          ? { before: recordBefore, after: stripSources(tidied.record).replace(/^## Record[ \t]*\r?\n+/, ""), status: "tidied" as const }
          : { before: recordBefore, after: recordBefore, status: tidied.status, ...(tidied.status === "unchanged" ? { reason: tidied.reason } : {}) };
      const withTidy = GraduationPreviewSchema.parse({
        ...withReady,
        ...(recordBefore ? { record } : {}),
        cost: { tidyUsd, totalUsd: spent() - spent0, capUsd: cfg.maxCostUsd, tokens: { tidy: tidyTokens, total: tokens() - tokens0 } },
      });
      await save(itemId, {
        jobId,
        state: "preview_ready",
        preview: withTidy,
        ...(tidiedRecord !== undefined && tidyHeld ? { tidy: { recordHash: recordHash!, record: tidiedRecord } } : {}),
        expiresAt: new Date(d.now().getTime() + ttl).toISOString(),
        ...(warnings.length ? { warnings } : {}),
      });
      settle(itemId, "preview_ready");
    } catch (e) {
      const code: ErrorCode =
        e instanceof CostCapError
          ? "cost_cap_exceeded"
          : e instanceof HubError && ErrorCodeSchema.safeParse(e.code).success
            ? (e.code as ErrorCode)
            : "engine_error"; // v1 codes the job schema also names; the job never sees unauthenticated
      await save(itemId, {
        jobId,
        state: "error",
        ...(warnings.length ? { warnings } : {}),
        error: {
          kind: "preview",
          code,
          message: `${(e as Error).message.split("\n")[0]!.slice(0, 280)}${code === "busy" ? " (the curator is mid-sweep; preview again shortly)" : ""}`,
        },
      }).catch(() => undefined);
      settle(itemId, "error");
    } finally {
      running.delete(itemId);
    }
  }

  return {
    /** Check the item and start the job; answers with the job id. Throws not_found, not_ready, assignee_busy. A start while one runs for the item returns that job. */
    async start(itemId: string, o: { flush?: boolean } = {}): Promise<{ jobId: string }> {
      const live = running.get(itemId);
      if (live) return { jobId: live.jobId };
      if (running.size >= maxQueued)
        throw new HubError("rate_limited", `${running.size} graduation previews are already queued; try again when some finish`, { retryAfterSeconds: "60" });
      await sweepExpired();
      const { item, all } = scope(itemId);
      const ready = readinessOf(item, all);
      if (!ready.ready) throw new HubError("not_ready", `${item.title} is not ready to graduate${ready.reason ? `: ${ready.reason}` : ""}`);
      const warnings: string[] = [];
      const assignee = String((item as { assignee?: unknown }).assignee ?? "");
      if (assignee) {
        const b = await d.busy(itemId, assignee);
        if (b.busy)
          throw new HubError("assignee_busy", `${assignee}'s thread on ${item.title} is running${b.reason ? ` (${b.reason})` : ""}; try again when it is idle`);
        if (b.warning) warnings.push(b.warning);
      }
      const jobId = `grad-${randomBytes(4).toString("hex")}`;
      running.set(itemId, { jobId, startedAt: d.now().toISOString() });
      void slot()
        .then(() => run(itemId, jobId, { flush: o.flush === true, warnings }))
        .catch(() => undefined)
        .finally(freeSlot);
      return { jobId };
    },

    async status(itemId: string): Promise<GraduationStatus> {
      const live = running.get(itemId);
      if (live) return { jobId: live.jobId, kind: "preview", state: "running", startedAt: live.startedAt };
      const row = await load(itemId);
      if (!row) return { state: "none" };
      // An item that is graduated AND archived is graduated, whatever the row says (a late archive-pending row must not show as an error).
      if (row.state !== "graduated" && row.preview && isDone(itemNow(itemId))) {
        if (row.state === "error" && row.error?.pendingArchive && !confirming.has(itemId)) await files.remove(file(itemId));
        return {
          state: "graduated",
          jobId: row.jobId,
          result: {
            graduated: true,
            entries: row.preview.contributions.map((c) => c.id),
            archived: row.preview.archive.map((a) => a.id),
            lateFolded: 0,
            unbound: 0,
            closedThreads: [],
          },
        };
      }
      if (row.state === "preview_ready") {
        if (row.expiresAt && Date.parse(row.expiresAt) <= d.now().getTime()) {
          await files.remove(file(itemId));
          return { state: "none" };
        }
        return {
          state: "preview_ready",
          jobId: row.jobId,
          preview: row.preview!,
          ...(row.expiresAt ? { expiresAt: row.expiresAt } : {}),
          ...(row.warnings ? { warnings: row.warnings } : {}),
        };
      }
      if (row.state === "graduated") return { state: "graduated", jobId: row.jobId, result: row.result! };
      return { state: "error", jobId: row.jobId, kind: row.error!.kind, code: row.error!.code, message: row.error!.message };
    },

    /**
     * Take the stored, unexpired preview when `token` matches (or any, when no token is given); 409 preview_stale otherwise. Taking consumes it: a second
     * take (a concurrent confirm) finds none until `release` puts it back. An item already graduated, or whose assignee is busy again, is refused.
     */
    async take(itemId: string, token?: string): Promise<{ jobId: string; preview: GraduationPreview; tidy?: PendingTidy; resume?: true }> {
      await sweepExpired();
      const s = await this.status(itemId);
      const row0 = await load(itemId);
      // A confirm that graduated but could not archive leaves an error row that keeps the preview: confirming again resumes it.
      const graduatedNow = !!(itemNow(itemId) as { graduated?: unknown } | undefined)?.graduated;
      const pending = graduatedNow && row0?.state === "error" && row0.error?.kind === "confirm" && row0.error.pendingArchive && row0.preview ? row0 : undefined;
      if (confirming.has(itemId) || (s.state !== "preview_ready" && !pending))
        throw new HubError("preview_stale", "there is no ready preview for this item (it expired, was used or none was made): preview again");
      const prev = pending ? pending.preview! : (s as Extract<GraduationStatus, { state: "preview_ready" }>).preview;
      const jobIdOut: string = pending ? pending.jobId : ((s as Extract<GraduationStatus, { state: "preview_ready" }>).jobId ?? "");
      let resume = false;
      if (token !== undefined && prev.token !== token)
        throw new HubError("preview_stale", "the preview token is unknown, used or for another preview: preview again");
      confirming.add(itemId); // no await between the check above and here: two confirms cannot both pass
      try {
        const { item } = scope(itemId);
        if ((item as { graduated?: unknown }).graduated) {
          if ((item as { archived?: unknown }).archived === true) {
            await files.remove(file(itemId)); // graduated and archived (a crash before `finish`): the preview is spent
            throw new HubError("preview_stale", `${item.title} is already graduated: nothing to confirm`);
          }
          resume = true; // graduated, archive never finished: the caller only archives, never re-sends
        }
        const assignee = String((item as { assignee?: unknown }).assignee ?? "");
        if (assignee && !resume) {
          // a resume only archives: a running thread does not matter
          const b = await d.busy(itemId, assignee);
          if (b.busy)
            throw new HubError(
              "assignee_busy",
              `${assignee}'s thread on ${item.title} is running${b.reason ? ` (${b.reason})` : ""}; try again when it is idle`,
            );
        }
      } catch (e) {
        confirming.delete(itemId);
        throw e;
      }
      const held = (await load(itemId))?.tidy;
      return { jobId: jobIdOut, preview: prev, ...(held ? { tidy: held } : {}), ...(resume ? { resume: true as const } : {}) };
    },

    /** A confirm graduated the item but the archive failed: keep the preview so the next confirm resumes. */
    async markArchivePending(itemId: string, jobId: string, preview: GraduationPreview, tidy?: PendingTidy): Promise<void> {
      confirming.delete(itemId);
      if (isDone(itemNow(itemId))) {
        await files.remove(file(itemId));
        return;
      } // the archive landed after all: nothing is pending
      await save(itemId, {
        jobId,
        state: "error",
        preview,
        ...(tidy ? { tidy } : {}),
        error: { kind: "confirm", code: "internal" as ErrorCode, message: "graduated, archive pending; confirm again to resume", pendingArchive: true },
      });
    },

    /** A direct graduate settled the item: drop any stored preview row for it. */
    async clear(itemId: string): Promise<void> {
      if (!confirming.has(itemId)) await files.remove(file(itemId));
    },

    /** Put a taken preview back (the confirm failed before it graduated or filed anything). */
    release(itemId: string): void {
      confirming.delete(itemId);
    },

    /** Record what confirm did: the status then reads `graduated` with the result; the pool of the item and its tasks is cleared. */
    async finish(itemId: string, jobId: string, result: GraduationResult): Promise<void> {
      await save(itemId, { jobId, state: "graduated", result });
      confirming.delete(itemId);
      if (d.clearObservations && result.graduated) {
        const { item, all } = scope(itemId);
        await d.clearObservations(descendantIds(item, all).map((i) => i.id as string)).catch(() => undefined);
      }
    },

    /** What the hub's store holds for the item and everything under it, per work item. */
    async observations(itemId: string): Promise<GraduationObservations> {
      const { item, all } = scope(itemId);
      const byWork: GraduationObservations["byWork"] = [];
      for (const i of descendantIds(item, all)) {
        const n = (await d.observations.read(i.id as string)).observations.length;
        if (n) byWork.push({ id: i.id as string, title: i.title, count: n });
      }
      return { total: byWork.reduce((t, w) => t + w.count, 0), byWork };
    },
  };
}
