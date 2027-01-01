import { randomUUID } from "node:crypto";
import { KeepLocalBodySchema, PromoteBodySchema, type ConsolidateResponse, type ConsolidateStartedResponse, type PromoteResponse } from "@wolfpack/protocol";
import { HttpError } from "../http-error.js";
import { readFrameFile, statFrame } from "../context/frames.js";
import { buildMemoryPlan } from "../memory/memory-plan.js";
import { patchMemorySettings, readMemorySettingsView } from "../memory/memory-settings.js";
import type { RouteDef } from "./router.js";

function firstLine(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 200);
}

/** The memory routes: status, plan, settings, topics, observations, tree, keep-local, the frame file, consolidate and promote. */
export function memoryRoutes(): RouteDef[] {
  return [
    {
      key: "GET /v1/wolves/:name/memory/settings",
      wolfScoped: true,
      handler: async (c) => {
        const { svc } = c;
        if (!svc.opts.configFile) throw new HttpError("not_found", "this wolf has no wolf.yaml to configure");
        const store = svc.settingsStore()!;
        c.res.setHeader("ETag", `"${store.rawDoc().etag}"`); // the etag PATCH needs as If-Match, the wolf.yaml hash PUT /settings uses
        return c.json(200, await readMemorySettingsView(store, svc.opts.den, svc.memoryOps.planContext()));
      },
    },
    {
      key: "PATCH /v1/wolves/:name/memory/settings",
      wolfScoped: true,
      handler: async (c) => {
        const { svc } = c;
        if (!svc.opts.configFile) throw new HttpError("not_found", "this wolf has no wolf.yaml to configure");
        const store = svc.settingsStore()!;
        const ifMatch = typeof c.req.headers["if-match"] === "string" ? c.req.headers["if-match"].replace(/^W\//, "").replace(/^"|"$/g, "") : undefined;
        return c.json(200, await patchMemorySettings(store, svc.opts.den, await c.body(), ifMatch, svc.memoryOps.planContext()));
      },
    },
    {
      key: "POST /v1/wolves/:name/memory/consolidate",
      wolfScoped: true,
      handler: async (c) => {
        const { svc } = c;
        const actions = svc.memoryOps.actions();
        // Consolidate shares the promote queue: refuse now rather than hold the request behind a long job.
        if (actions.isBusy() || actions.isConsolidating?.() || svc.memoryOps.consolidating())
          throw new HttpError("memory_busy", "a promote or consolidation is running; retry when it finishes");
        // A consolidation takes minutes: start it, answer at once, report the outcome as consolidate_finished.
        const jobId = `consolidate-${randomUUID().slice(0, 8)}`;
        svc.memoryOps.setConsolidating({ jobId });
        svc.memoryOps.emit({ type: "consolidate_started", domain: "memory", target: { kind: "session" }, jobId });
        // Started from an async function so a synchronous throw from consolidate() also ends in consolidate_finished.
        void (async () => actions.consolidate())()
          .then((r) => {
            const counts: ConsolidateResponse = {
              observationsProcessed: r.observationsProcessed,
              topicsCreated: r.topicsCreated,
              topicsMerged: r.topicsMerged,
              topicsSkipped: r.topicsSkipped,
              claimsSubmitted: r.claimsSubmitted,
              ...(r.recordsWritten !== undefined ? { recordsWritten: r.recordsWritten } : {}),
              ...(r.observationsPending !== undefined ? { observationsPending: r.observationsPending } : {}),
              ...(r.retryAt !== undefined ? { retryAt: r.retryAt } : {}),
              topicIds: r.topicIds ?? [],
            };
            svc.memoryOps.setLastConsolidate({ jobId, at: new Date().toISOString(), result: "finished", counts });
            svc.memoryOps.setConsolidating(null);
            svc.memoryOps.emit({ type: "consolidate_finished", domain: "memory", target: { kind: "session" }, jobId, result: counts });
          })
          .catch((e: unknown) => {
            console.error(`[wolfd] consolidate failed: ${firstLine(e)}`);
            const message = "consolidation failed";
            svc.memoryOps.setLastConsolidate({ jobId, at: new Date().toISOString(), result: "failed", message });
            svc.memoryOps.setConsolidating(null);
            svc.memoryOps.emit({ type: "consolidate_finished", domain: "memory", target: { kind: "session" }, jobId, error: message });
          });
        const body: ConsolidateStartedResponse = { jobId };
        return c.json(202, body);
      },
    },
    {
      key: "GET /v1/wolves/:name/memory/plan",
      wolfScoped: true,
      handler: async (c) => {
        const { svc } = c;
        const { state, reason } = svc.memory.memoryState(svc.memoryOps.readInput());
        if (state === "inert" || state === "off") throw new HttpError("memory_unavailable", reason);
        const doc = svc.opts.configFile ? svc.settingsStore()!.rawDoc().doc : {};
        return c.json(200, await buildMemoryPlan({ ...svc.memoryOps.planContext(), doc, den: svc.opts.den!, query: Object.fromEntries(c.url.searchParams) }));
      },
    },
    {
      key: "GET /v1/wolves/:name/memory",
      wolfScoped: true,
      handler: async (c) => {
        const { svc } = c;
        const thread = c.url.searchParams.get("thread");
        if (thread !== null) await svc.threads.open(thread);
        // The binding is per conversation: the asked thread's, else home's.
        const t = thread !== null ? svc.checkThread(thread) : svc.threads.home();
        const bound = svc.opts.den ? await svc.memory.readBound(svc.opts.den, t.conv.id, svc.opts.work ?? {}) : null;
        const status = await svc.memory.readMemoryStatus(
          svc.memoryOps.readInput(),
          svc.memoryOps.lastPromote(),
          bound,
          (svc.opts.den ? svc.memoryOps.actionsFor()?.promotingJob?.() : null) ?? null,
        );
        const consolidating = svc.memoryOps.consolidating() ?? (svc.opts.den && svc.memoryOps.actionsFor()?.isConsolidating?.() ? { jobId: "auto" } : null);
        return c.json(200, { ...status, ...(consolidating ? { consolidating } : {}), lastConsolidate: svc.memoryOps.lastConsolidate() });
      },
    },
    {
      key: "GET /v1/wolves/:name/frame-file",
      wolfScoped: true,
      handler: async (c) => {
        const { svc } = c;
        if (!svc.opts.wolfHome) throw new HttpError("not_found", "this wolf has no home to keep frames in");
        const framePath = c.url.searchParams.get("path");
        // A cheap version for pollers: the file's mtime and size. A matching If-None-Match is a 304 without reading the file.
        const st = await statFrame(svc.opts.wolfHome, framePath);
        const etag = `"${Math.floor(st.mtimeMs).toString(36)}-${st.size.toString(36)}"`;
        const lastModified = new Date(st.mtimeMs).toUTCString();
        if (c.req.headers["if-none-match"] === etag) {
          c.res.writeHead(304, { ETag: etag, "Last-Modified": lastModified, "Cache-Control": "no-store" });
          c.res.end();
          return;
        }
        const bytes = await readFrameFile(svc.opts.wolfHome, framePath);
        c.res.writeHead(200, {
          ETag: etag,
          "Last-Modified": lastModified,
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": bytes.length,
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "sandbox",
          "Cache-Control": "no-store",
        });
        c.res.end(bytes);
        return;
      },
    },
    {
      key: "GET /v1/wolves/:name/memory/topics/:id",
      wolfScoped: true,
      handler: async (c) => {
        const { svc } = c;
        if (!svc.memory.isTopicId(c.params.id)) throw new HttpError("invalid_request", "malformed topic id");
        const scope = c.url.searchParams.get("scope");
        if (scope !== null && scope !== "den" && scope !== "session") throw new HttpError("invalid_request", "scope must be den or session");
        const { state, reason } = svc.memory.memoryState(svc.memoryOps.readInput());
        if (state === "inert" || state === "off") throw new HttpError("memory_unavailable", reason);
        const topic = svc.memory.readMemoryTopic(svc.opts.den!, c.params.id, scope ?? undefined);
        if (!topic) throw new HttpError("not_found", `topic ${c.params.id}`);
        return c.json(200, topic);
      },
    },
    {
      key: "GET /v1/wolves/:name/memory/observations",
      wolfScoped: true,
      handler: async (c) => {
        const { svc } = c;
        const rawLimit = c.url.searchParams.get("limit");
        if (rawLimit !== null && !/^[1-9]\d{0,6}$/.test(rawLimit)) throw new HttpError("invalid_request", "limit must be a positive integer");
        const { state, reason } = svc.memory.memoryState(svc.memoryOps.readInput());
        if (state === "inert" || state === "off") throw new HttpError("memory_unavailable", reason);
        return c.json(
          200,
          await svc.memory.readMemoryObservations(
            svc.opts.den!,
            rawLimit === null ? undefined : Number(rawLimit),
            svc.opts.work ?? {},
            Date.now(),
            c.url.searchParams.get("cursor"),
          ),
        );
      },
    },
    {
      key: "GET /v1/wolves/:name/memory/session-topics",
      wolfScoped: true,
      handler: async (c) => {
        const { svc } = c;
        const { state, reason } = svc.memory.memoryState(svc.memoryOps.readInput());
        if (state === "inert" || state === "off") throw new HttpError("memory_unavailable", reason);
        const rawTopicLimit = c.url.searchParams.get("limit");
        if (rawTopicLimit !== null && !/^[1-9]\d{0,6}$/.test(rawTopicLimit)) throw new HttpError("invalid_request", "limit must be a positive integer");
        return c.json(
          200,
          svc.memory.readSessionTopics(svc.opts.den!, {
            ...(rawTopicLimit === null ? {} : { limit: Number(rawTopicLimit) }),
            cursor: c.url.searchParams.get("cursor"),
          }),
        );
      },
    },
    {
      key: "PUT /v1/wolves/:name/memory/topics/:id/keep-local",
      wolfScoped: true,
      handler: async (c) => {
        const { svc } = c;
        if (!svc.memory.isTopicId(c.params.id)) throw new HttpError("invalid_request", "malformed topic id");
        const body = KeepLocalBodySchema.safeParse(await c.body());
        if (!body.success) throw new HttpError("invalid_request", "body must be {keepLocal: boolean}");
        const { state, reason } = svc.memory.memoryState(svc.memoryOps.readInput());
        if (state === "inert" || state === "off") throw new HttpError("memory_unavailable", reason);
        if (!svc.memory.setTopicKeepLocal(svc.opts.den!, c.params.id, body.data.keepLocal)) throw new HttpError("not_found", `topic ${c.params.id}`);
        return c.json(200, { id: c.params.id, keepLocal: body.data.keepLocal });
      },
    },
    {
      key: "GET /v1/wolves/:name/memory/tree",
      wolfScoped: true,
      handler: async (c) => {
        const { svc } = c;
        const { state, reason } = svc.memory.memoryState(svc.memoryOps.readInput());
        if (state === "inert" || state === "off") throw new HttpError("memory_unavailable", reason);
        return c.json(200, await svc.memory.readMemoryTree(svc.opts.den!, svc.opts.work ?? {}));
      },
    },
    {
      key: "GET /v1/wolves/:name/memory/tree/:workId",
      wolfScoped: true,
      handler: async (c) => {
        const { svc } = c;
        if (c.params.workId !== "den" && !svc.memory.isWorkId(c.params.workId)) throw new HttpError("invalid_request", "malformed work id");
        const rawLimit = c.url.searchParams.get("limit");
        if (rawLimit !== null && !/^[1-9]\d{0,6}$/.test(rawLimit)) throw new HttpError("invalid_request", "limit must be a positive integer");
        const { state, reason } = svc.memory.memoryState(svc.memoryOps.readInput());
        if (state === "inert" || state === "off") throw new HttpError("memory_unavailable", reason);
        return c.json(
          200,
          await svc.memory.readMemoryNode(svc.opts.den!, c.params.workId, svc.opts.work ?? {}, rawLimit === null ? undefined : Number(rawLimit)),
        );
      },
    },
    {
      key: "POST /v1/wolves/:name/memory/promote",
      wolfScoped: true,
      handler: async (c) => {
        const { svc } = c;
        const actions = svc.memoryOps.actions();
        if (!actions.promoteEnabled) throw new HttpError("promote_unavailable", "promote needs KB roots (KB_BASE and KB_OPS); this wolf has none");
        // Optional body {ids}: promote only those topics. No body (or a malformed one): every topic.
        const pbody = PromoteBodySchema.safeParse(await c.body());
        const ids = pbody.success ? pbody.data.ids : undefined;
        const start = actions.promote(ids?.length ? { ids } : undefined);
        // The extension emits promote_started/finished/failed itself; `done` is only observed here so a failed job
        // is not an unhandled rejection.
        if (start.status === "started") start.done.catch(() => {});
        const body: PromoteResponse = { jobId: start.jobId, status: start.status };
        return c.json(202, body);
      },
    },
  ];
}
