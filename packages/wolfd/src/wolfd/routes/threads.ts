import { autonomyOf, CreateThreadBodySchema, ThreadPatchSchema, type AnyThreadSummary, type ThreadSettings } from "@wolfpack/protocol";
import { HttpError } from "../http-error.js";
import type { RouteDef } from "./router.js";
import { sessionSizesByType } from "../threads/session-sizes.js";
import { loadThreads, removeThread, saveThread, setThreadArchived } from "../threads/threads.js";

const FAILED_LISTED_MS = 7 * 86_400_000;

/** The wolf a create names: the body's `wolf` (v1), else the `wolf` query. */
function wolfOfCreate(raw: unknown, url: URL): string | null {
  const named = raw && typeof raw === "object" ? (raw as { wolf?: unknown }).wolf : undefined;
  return typeof named === "string" ? named : url.searchParams.get("wolf");
}

export function threadsRoutes(): RouteDef[] {
  return [
    {
      key: "GET /v1/threads",
      handler: async (c) => {
        const { url, svc } = c;
        svc.checkWolf(url.searchParams.get("wolf") ?? svc.name);
        // The sidebar draws parents and running subagents only; settled subagents (done/failed/stopped) are most of a long-lived
        // wolf's threads, so they come only with `?all=1`, and without the per-thread workspace lookup.
        const all = url.searchParams.get("all") === "1";
        const summaries = svc.threads.summaries();
        const settledChild = (s: AnyThreadSummary) => s.kind === "subagent" && (s.state === "done" || s.state === "failed" || s.state === "stopped");
        const visible = url.searchParams.get("archived") === "1" ? summaries : summaries.filter((s) => !s.archived);
        const since = url.searchParams.get("failed") === "1" ? Date.now() - FAILED_LISTED_MS : Infinity;
        const lately = (s: AnyThreadSummary) => s.state === "failed" && Date.parse(s.finishedAt ?? "") >= since;
        const listed = all ? visible : visible.filter((s) => !settledChild(s) || lately(s));
        return c.json(200, { items: await Promise.all(listed.map((s) => (settledChild(s) ? s : svc.threads.withWorkspace(s)))), next: null });
      },
    },
    {
      key: "POST /v1/threads",
      handler: async (c) => {
        const { url, svc } = c;
        // The v1 body names the wolf; the `wolf` query is the older form.
        const raw = await c.body();
        svc.checkWolf(wolfOfCreate(raw, url) ?? svc.name);
        const body = CreateThreadBodySchema.safeParse(raw);
        if (!body.success) throw new HttpError("invalid_request", 'body must be {kind:"home"} or {kind:"feature", workItemId, firstPrompt?, openerThreadId?}');
        if (body.data.kind === "feature") {
          const { firstPrompt, openerThreadId } = body.data;
          const r = await svc.threads.openFeature(body.data.workItemId);
          const summary = firstPrompt || openerThreadId ? await svc.threads.handoff(r, { firstPrompt, openerThreadId }) : r.summary;
          return c.json(r.created ? 201 : 200, summary);
        }
        // The home thread is the engine root conversation: it always exists once the process is up.
        const status = svc.threads.claimHomeCreated() ? 201 : 200;
        return c.json(status, await svc.threads.withWorkspace(svc.threads.home().threadSummary()));
      },
    },
    {
      key: "GET /v1/threads/:id/settings",
      handler: (c) => c.json(200, c.svc.threads.settingsResponse(c.svc.checkThread(c.params.id))),
    },
    {
      key: "PATCH /v1/threads/:id",
      handler: async (c) => {
        const { params, svc } = c;
        const th = svc.threads;
        // Settings and close/reopen in one call (04-thread.md section 7). Every validation refusal comes before the first write. Settings are applied first (a refused configure restores the old record and throws), and only then is the thread closed or reopened, so a failed call never leaves a half-applied patch.
        const t = svc.checkThread(params.id);
        const body = ThreadPatchSchema.safeParse(await c.body());
        if (!body.success)
          throw new HttpError(
            "invalid_request",
            "body must be {tier?: main|smart|fast, autonomy?: ask|auto-ship|hands-off, steer?: boolean, color?: <palette key>|null, closed?: boolean} with at least one",
          );
        const { closed, color, autoShip, ...restWire } = body.data;
        // An older console sends only the boolean: it maps to ask or auto-ship (it never sets hands-off).
        const rest = autoShip !== undefined && restWire.autonomy === undefined ? { ...restWire, autonomy: autonomyOf({ autoShip }) } : restWire;
        const hasSettings = color !== undefined || Object.keys(rest).length > 0;
        if (hasSettings && (t.isChild || t.summary.kind === "process"))
          throw new HttpError("invalid_request", `a ${t.summary.kind} thread has no composer settings`);
        if (closed !== undefined) th.checkFeature(params.id);
        const reopening = closed === false && !!t.summary.closed;
        if (reopening) {
          const graduated = await th.closedReasonOf(t.summary.boundWorkItem ?? "", t.summary.id);
          if (graduated) {
            if (t.summary.closedReason !== graduated) th.markClosed(t, graduated);
            throw new HttpError("thread_graduated", "the work item has graduated or is archived; its thread stays closed");
          }
        }
        if (hasSettings) {
          const prev = t.settings;
          const next: ThreadSettings = { ...prev, ...rest };
          if (color === null) delete next.color;
          else if (color !== undefined) next.color = color;
          if (next.tier !== prev.tier && !svc.opts.conversations?.setTier) throw new HttpError("invalid_request", "this wolf cannot switch model tiers");
          // Record first (a refused save changes nothing), then apply; a refused configure puts the old record back.
          th.persistSettings(t, next);
          try {
            await t.applySettings(next);
          } catch (e) {
            try {
              th.persistSettings(t, prev);
            } catch {
              /* best effort */
            }
            throw new HttpError("engine_error", `could not switch to the ${next.tier} tier: ${e instanceof Error ? e.message : String(e)}`);
          }
          th.mirrorAutoShip(t);
        }
        // Close is idempotent: an already closed thread keeps its reason (graduated stays graduated).
        if (closed === true && !t.summary.closed) th.closeByOwner(t);
        if (reopening) {
          const saved = svc.opts.den ? loadThreads(svc.opts.den).find((s) => s.id === t.summary.id) : undefined;
          const { closed: _c, closedReason: _r, ...open } = t.summary;
          t.summary = open;
          if (svc.opts.den && saved) {
            const { closedReason: _drop, ...keep } = saved;
            saveThread(svc.opts.den, keep, (e) => svc.opts.onError?.(e));
          }
          th.forgetCloseCheck(t.summary.id);
        }
        const summary = t.threadSummary();
        th.emitWolf({ type: "thread-updated", thread: summary });
        return c.json(200, summary);
      },
    },
    {
      key: "POST /v1/threads/:id/archive",
      handler: (c) => {
        const { svc } = c;
        const t = svc.threads.checkFeature(c.params.id);
        t.summary = { ...t.summary, archived: true };
        if (svc.opts.den) setThreadArchived(svc.opts.den, t.summary.id, true, (e) => svc.opts.onError?.(e));
        svc.threads.emitWolf({ type: "thread-updated", thread: t.threadSummary() });
        return c.json(200, { archived: true });
      },
    },
    {
      key: "GET /v1/wolves/:name/session-sizes",
      wolfScoped: true,
      handler: (c) => {
        const { svc } = c;
        const den = svc.opts.den;
        const featureConversationIds = den ? loadThreads(den, (e) => svc.opts.onError?.(e)).map((s) => s.conversationId) : [];
        return c.json(200, sessionSizesByType(den, { homeConversationId: String(svc.threads.home().conv.id), featureConversationIds }));
      },
    },
    {
      key: "DELETE /v1/threads/:id",
      handler: async (c) => {
        const { svc } = c;
        const t = svc.threads.checkFeature(c.params.id);
        if (!t.summary.closed) throw new HttpError("thread_open", "close the thread before removing it");
        // Stop its sub-agents, detach the live thread, drop the registry record. The engine has no conversation-delete API:
        // the stored conversation rows stay. The work item is never touched.
        svc.threads.detach(t);
        await t.close().catch(() => {});
        if (svc.opts.den) removeThread(svc.opts.den, t.summary.id, (e) => svc.opts.onError?.(e));
        svc.threads.forgetCloseCheck(t.summary.id);
        svc.threads.emitWolf({ type: "thread-updated", thread: { ...t.threadSummary(), closed: true } });
        return c.json(200, { removed: true });
      },
    },
    {
      key: "GET /v1/threads/:id/children",
      handler: async (c) => {
        const { svc, url } = c;
        const t = svc.checkThread(c.params.id);
        // Default: live children plus the 20 most recent settled ones finished within 24 h, settled ones without the workspace lookup.
        // `?all=1` returns every child with workspaces (the subagent modal's done list).
        const all = url.searchParams.get("all") === "1";
        const kids = svc.threads.subagents()?.children(t.summary.id) ?? [];
        const isSettled = (s: AnyThreadSummary) => s.state === "done" || s.state === "failed" || s.state === "stopped";
        if (all) return c.json(200, { items: await Promise.all(kids.map((k) => svc.threads.withWorkspace(k))), next: null });
        const cutoff = Date.now() - 24 * 3600_000;
        const finished = (s: AnyThreadSummary) => (s.finishedAt ? Date.parse(s.finishedAt) : 0);
        const recent = kids
          .filter((s) => isSettled(s) && finished(s) >= cutoff)
          .sort((a, b) => finished(b) - finished(a))
          .slice(0, 20);
        const keep = new Set(recent.map((s) => s.id));
        const listed = kids.filter((s) => !isSettled(s) || keep.has(s.id));
        return c.json(200, { items: await Promise.all(listed.map((s) => (isSettled(s) ? s : svc.threads.withWorkspace(s)))), next: null });
      },
    },
    {
      key: "GET /v1/threads/:id/ledger",
      handler: (c) => {
        const t = c.svc.checkThread(c.params.id);
        const entries = t.ledger();
        if (!entries) throw new HttpError("not_found", `thread ${t.summary.id} has no ledger`);
        return c.json(200, { entries });
      },
    },
    {
      key: "GET /v1/threads/:id",
      handler: async (c) => {
        const { url } = c;
        const rawLimit = url.searchParams.get("limit");
        let limit: number | undefined;
        if (rawLimit !== null) {
          limit = Number(rawLimit);
          if (!Number.isInteger(limit) || limit < 1) throw new HttpError("invalid_request", "limit must be a positive integer");
        }
        const before = url.searchParams.get("before");
        if (before !== null && limit === undefined) throw new HttpError("invalid_request", "before needs limit");
        const t = c.svc.checkThread(c.params.id);
        const opts = { ...(limit !== undefined ? { limit } : {}), ...(before ? { before } : {}) };
        const detail = before && limit !== undefined ? await t.detailBefore(limit, before) : t.detail(opts);
        return c.json(200, await c.svc.threads.withWorkspace(detail));
      },
    },
  ];
}
