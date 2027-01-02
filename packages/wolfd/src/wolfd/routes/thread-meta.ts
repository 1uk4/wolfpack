import { CompactBodySchema, FreshStartBodySchema, FreshStartPageBodySchema, PutThreadFocusBodySchema, ThreadModelSchema } from "@wolfpack/protocol";
import { HttpError } from "../http-error.js";
import type { WolfdContext } from "../wolfd-context.js";
import type { RouteDef } from "./router.js";
import { askForPage, freshStartThread } from "../threads/fresh-start/fresh-start.js";
import { loadThreadModel, saveThreadModel } from "../threads/threads.js";

const homeThread = (svc: WolfdContext, id: string) => {
  const t = svc.checkThread(id);
  if (t.summary.kind !== "home") throw new HttpError("invalid_request", "only the home thread can start fresh");
  return t;
};

/** Per-thread model, focus, context, compaction, cost and git row. */
export function threadMetaRoutes(): RouteDef[] {
  return [
    {
      key: "GET /v1/threads/:id/context",
      handler: async (c) => c.json(200, await c.svc.checkThread(c.params.id).contextStats()),
    },
    {
      key: "POST /v1/threads/:id/compact",
      handler: async (c) => {
        const t = c.svc.checkThread(c.params.id);
        await c.svc.assertOpen(t);
        const body = CompactBodySchema.safeParse((await c.body()) ?? {});
        if (!body.success) throw new HttpError("invalid_request", "body must be {instructions?: string}");
        const announce = () => c.svc.threads.emitWolf({ type: "thread-updated", thread: t.threadSummary() });
        try {
          await t.compact(body.data.instructions?.trim() || undefined, announce);
        } catch (e) {
          throw new HttpError("engine_error", `could not compact: ${e instanceof Error ? e.message : String(e)}`);
        }
        announce();
        return c.json(200, { accepted: true });
      },
    },
    {
      key: "POST /v1/threads/:id/fresh-start",
      handler: async (c) => {
        const t = homeThread(c.svc, c.params.id);
        await c.svc.assertOpen(t);
        const body = FreshStartBodySchema.safeParse(await c.body());
        if (!body.success) throw new HttpError("invalid_request", "body must be {handoff, requestId}");
        await freshStartThread(c.svc, t, body.data);
        return c.json(200, { accepted: true });
      },
    },
    {
      key: "POST /v1/threads/:id/fresh-start/page",
      handler: async (c) => {
        const t = homeThread(c.svc, c.params.id);
        await c.svc.assertOpen(t);
        const body = FreshStartPageBodySchema.safeParse(await c.body());
        if (!body.success) throw new HttpError("invalid_request", "body must be {pressId}");
        await askForPage(c.svc, t, body.data.pressId);
        return c.json(200, { accepted: true });
      },
    },
    {
      key: "GET /v1/threads/:id/model",
      handler: (c) => {
        const t = c.svc.checkThread(c.params.id);
        const den = c.svc.opts.den;
        const stored = den ? loadThreadModel(den, t.summary.id, t.summary.kind === "home") : null;
        return c.json(200, { model: stored, ...c.svc.threads.effectiveModelView(t, stored) });
      },
    },
    {
      key: "PUT /v1/threads/:id/model",
      handler: async (c) => {
        const { svc } = c;
        const t = svc.checkThread(c.params.id);
        if (t.isChild || t.summary.kind === "process") throw new HttpError("invalid_request", `a ${t.summary.kind} thread has no model setting`);
        const body = ThreadModelSchema.safeParse(await c.body());
        if (!body.success) throw new HttpError("invalid_request", "body must be {model: {provider, id} | null}");
        const den = svc.opts.den;
        if (!den) throw new HttpError("memory_unavailable", "this wolf has no den to keep a model in");
        if (body.data.model) await svc.threads.assertPickableModel(body.data.model);
        if (!saveThreadModel(den, t.summary.id, t.summary.kind === "home", body.data.model, (e) => svc.opts.onError?.(e)))
          throw new HttpError("invalid_request", `thread ${t.summary.id} keeps no settings`);
        // Takes effect from the next turn; a running turn finishes on the model it started with.
        await t.refreshModel().catch((e) => svc.opts.onError?.(e));
        svc.threads.emitWolf({ type: "thread-updated", thread: t.threadSummary() });
        return c.json(200, { ...body.data, ...svc.threads.effectiveModelView(t, body.data.model) });
      },
    },
    {
      key: "GET /v1/threads/:id/focus",
      handler: (c) => c.json(200, c.svc.threads.focusView(c.svc.checkThread(c.params.id))),
    },
    {
      key: "PUT /v1/threads/:id/focus",
      handler: async (c) => {
        const { svc } = c;
        const t = svc.checkThread(c.params.id);
        if (t.isChild || t.summary.kind === "process") throw new HttpError("invalid_request", `a ${t.summary.kind} thread cannot be focused`);
        await svc.assertOpen(t);
        const body = PutThreadFocusBodySchema.safeParse(await c.body());
        if (!body.success) throw new HttpError("invalid_request", "body must be {workspace?, itemId?} with at least one");
        if (!svc.opts.den) throw new HttpError("memory_unavailable", "this wolf has no den to keep a focus in");
        await svc.threads.moveFocus(t, body.data);
        return c.json(200, svc.threads.focusView(t));
      },
    },
    {
      key: "DELETE /v1/threads/:id/focus",
      handler: (c) => {
        const { svc } = c;
        const t = svc.checkThread(c.params.id);
        svc.threads.clearFocus(t);
        return c.json(200, svc.threads.focusView(t));
      },
    },
    {
      key: "GET /v1/threads/:id/cost",
      handler: async (c) => {
        const t = c.svc.checkThread(c.params.id);
        return c.json(
          200,
          (await c.svc.opts.threadCosts?.get(t.summary.id)) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0, usd: null, partial: true },
        );
      },
    },
    {
      key: "GET /v1/threads/:id/cost-split",
      handler: async (c) => {
        const t = c.svc.checkThread(c.params.id);
        const costs = c.svc.opts.threadCosts;
        if (!costs) throw new HttpError("not_found", "this wolf keeps no cost split");
        return c.json(200, await costs.split(t.summary.id, t.summary.kind === "feature" ? t.summary.boundWorkItem : undefined));
      },
    },
    {
      key: "GET /v1/threads/:id/git",
      handler: async (c) => {
        const t = c.svc.checkThread(c.params.id);
        const ws = await c.svc.threads.workspaceOf(t);
        if (!ws) return c.json(200, { worktree: null });
        return c.json(200, await c.svc.threads.gitInfo().row(ws));
      },
    },
  ];
}
