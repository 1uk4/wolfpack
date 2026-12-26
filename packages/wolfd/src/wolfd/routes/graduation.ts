import { GraduationConfirmBodySchema, type GraduationResult } from "@wolfpack/protocol";
import { HttpError } from "../http-error.js";
import { THREAD_RUNNING_MESSAGE } from "../../memory/actions.js";
import type { RouteCtx, RouteDef } from "./router.js";

/** The wolf's graduation actions, after the checks every graduate route shares (the wolf check ran in the router). */
function graduationFor(c: RouteCtx, validated?: () => void) {
  const { svc } = c;
  if (!svc.memory.isWorkId(c.params.id)) throw new HttpError("invalid_request", "malformed work item id");
  validated?.();
  if (!svc.opts.work?.endpoint) throw new HttpError("memory_unavailable", "no Work API configured on this wolf (WORK_ENDPOINT / WORK_TOKEN)");
  const actions = svc.graduation.actions();
  if (!actions) throw new HttpError("memory_unavailable", "this wolf cannot graduate work (the tasks extension is not loaded)");
  return actions;
}

/** The graduation routes: preview and confirm run as background jobs; status reports the job, or a still-fresh preview. */
export function graduationRoutes(): RouteDef[] {
  return [
    {
      key: "POST /v1/wolves/:name/work/:id/graduate/preview",
      wolfScoped: true,
      handler: async (c) => {
        const { svc, params } = c;
        const actions = graduationFor(c);
        const job = svc.graduation.jobs.start(
          params.name,
          params.id,
          "preview",
          async () => ({ kind: "preview", preview: await actions.preview(params.id) }),
          (e) => svc.graduation.failure(e),
        );
        return c.json(200, job);
      },
    },
    {
      key: "POST /v1/wolves/:name/work/:id/graduate/confirm",
      wolfScoped: true,
      handler: async (c) => {
        const { svc, params } = c;
        const parsed = GraduationConfirmBodySchema.safeParse(await c.body());
        const actions = graduationFor(c, () => {
          if (!parsed.success) throw new HttpError("invalid_request", "body must be {token}");
        });
        if (!parsed.success) throw new HttpError("invalid_request", "body must be {token}");
        const token = parsed.data.token;
        const job = svc.graduation.jobs.start(
          params.name,
          params.id,
          "confirm",
          async () => {
            const done = await actions.confirm(params.id, token);
            // Filed, not graduated: the hub graduates on the owner's approval, and onApprovedRequest closes the feature threads then.
            const result: GraduationResult = {
              graduated: false,
              requestId: done.requestId,
              status: done.status,
              entries: done.entries,
              archived: done.archived,
              lateFolded: done.lateFolded,
              unbound: done.unbound,
              closedThreads: [],
            };
            return { kind: "confirm", result };
          },
          (e) => svc.graduation.failure(e),
        );
        return c.json(200, job);
      },
    },
    {
      key: "GET /v1/wolves/:name/work/:id/graduate/status",
      wolfScoped: true,
      handler: async (c) => {
        const { svc, params } = c;
        const actions = graduationFor(c);
        // A preview that could be approved is only shown while the feature thread is idle: a stale tab cannot approve a running feature.
        const reply = (body: { state: string; [k: string]: unknown }) => {
          const busy = body.state === "preview_ready" ? svc.graduation.threadRunningReason(params.id) : undefined;
          if (busy) throw new HttpError("thread_running", `${THREAD_RUNNING_MESSAGE}: ${busy}`);
          return c.json(200, body);
        };
        const known = svc.graduation.jobs.get(params.name, params.id);
        // A confirm that failed for another reason than a stale token left the preview valid: it is ready to confirm again.
        const retryable = known?.state === "error" && known.kind === "confirm" && known.code !== "preview_stale";
        if (known && !retryable) return reply(known);
        // No job in memory (wolfd restarted), or a failed confirm: a preview whose token file is still fresh is ready to confirm.
        const preview = await actions.pendingPreview(params.id).catch(() => undefined);
        if (!preview && known) return reply(known);
        if (preview && known?.state === "error")
          return reply({ state: "preview_ready", preview, lastError: { kind: known.kind, code: known.code, message: known.message } });
        return reply(preview ? { state: "preview_ready", preview } : { state: "none" });
      },
    },
    {
      key: "GET /v1/wolves/:name/work/:id/graduate/observations",
      wolfScoped: true,
      handler: async (c) => {
        const { svc, params } = c;
        const actions = graduationFor(c);
        try {
          return c.json(200, await actions.observations(params.id));
        } catch (e) {
          const f = svc.graduation.failure(e);
          throw new HttpError(f.code, f.message);
        }
      },
    },
  ];
}
