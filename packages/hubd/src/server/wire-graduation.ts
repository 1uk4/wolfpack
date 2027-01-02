/** Graduation, needs-you and KB-domain read helpers (moved verbatim out of createHubServer). */
import { join } from "node:path";
import { OWNER_ASSIGNEE, roleCan, type FlushWarning, type FlushWorkObservationsResponse } from "@wolfpack/protocol";
import { loadWorkState } from "@wolfpack/kb-store/client";
import { listDomainDirs } from "@wolfpack/kb-read/graph";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import { graduationHolders } from "@wolfpack/work";
import { HubError } from "./errors.js";
import { createPushFiles } from "../ports/push-files.js";
import { createNeedsYouStore } from "../services/activity/needs-you-store.js";
import type { AuthIdentity } from "../services/auth/auth.js";
import { createGraduationJobs, graduationEngine } from "../services/graduation/graduation-job.js";
import { createNeedsYou } from "../services/activity/needs-you.js";
import type { createKbSettingsStore } from "../services/kb/kb-settings.js";
import type { createWorkObservationStore } from "../services/work/work-observations.js";
import type { createApprovalStore } from "../services/work/work-approvals.js";
import type { WolfMessageStore } from "../services/messages/wolf-messages.js";
import type { createEventBus } from "../services/events/events.js";
import type { createRegistry } from "../services/registry/registry.js";
import type { Relay } from "../services/relay/index.js";
import type { CommandHub } from "../services/commands/commands.js";
import type { Curator } from "../services/curator/curator.js";
import type { PendingPromotes } from "../services/curator/pending-promotes.js";
import type { HubOptions } from "../server.js";

export interface WireGraduationDeps {
  connections(): import("../services/connections/connection-store.js").ConnectionStore;
  roots: KbRoots;
  kbSettings: ReturnType<typeof createKbSettingsStore>;
  workObservations: ReturnType<typeof createWorkObservationStore>;
  approvals: ReturnType<typeof createApprovalStore>;
  wolfMessages: WolfMessageStore;
  /** A message was decided: send its machine commands. */
  messageDecided: (id: string) => void;
  bus: ReturnType<typeof createEventBus>;
  itemDomain: (id: string) => string | undefined;
  workRev: { n: number };
  /** Late getters: each of these is assigned after this wiring is built. */
  registry: () => ReturnType<typeof createRegistry>;
  relay: () => Relay;
  commandHub: () => CommandHub;
  curator: () => Curator | undefined;
  pendingPromotes: () => PendingPromotes | undefined;
  loopAttention: () => { workId: string; runId: string; raisedAt: string; text: string }[];
  loopRun: (workId: string, runId: string) => { wolf: string; threadId?: string } | undefined;
}

function toolAsks<T>(read: () => T, none: T): T {
  try {
    return read();
  } catch (e) {
    console.error(`hubd: needs-you without the waiting tool calls: ${e instanceof Error ? e.message : String(e)}`);
    return none;
  }
}

export function wireGraduation(opts: HubOptions, d: WireGraduationDeps) {
  const { roots, kbSettings, workObservations, approvals, bus, itemDomain, workRev } = d;
  type R = ReturnType<typeof createRegistry>;
  const registry = {
    list: ((...a: Parameters<R["list"]>) => d.registry().list(...a)) as R["list"],
    rolesOf: ((...a: Parameters<R["rolesOf"]>) => d.registry().rolesOf(...a)) as R["rolesOf"],
  };
  /** F9d: the item graduated. Announce it, and note the promote its holder machine owes (delivered now if the machine is up, else when it reports in; decision 0088). Never delays or fails the approval. */
  const announceGraduated = (itemId: string, contributionIds: string[], domain: string | undefined): void => {
    bus.workGraduated({ itemId, contributionIds }, domain);
    workRev.n++;
    bus.graphChanged(["work-item"]); // bust the graph cache (its key holds workRev.n) and tell consoles
    try {
      const assignee = (loadWorkState(roots).get(itemId as never) as { assignee?: string } | undefined)?.assignee;
      for (const h of graduationHolders(assignee, OWNER_ASSIGNEE, registry.list("wolves") as { name: string; host?: string }[])) {
        void d.pendingPromotes()?.record({ itemId, wolf: h.wolf, host: h.host, ...(domain ? { domain } : {}) });
      }
    } catch (e) {
      console.error(`hubd: could not note the promote for ${itemId}: ${(e as Error).message}`);
    }
  };
  // Decision 0072: needs-you is built on read (fan-out over the relay collector, approvals store), with each wolf's last answer kept on disk.
  /** A wolf's thread list: the v1 page {items,next}, or the legacy {threads} of an older wolfd. */
  const threadList = (b: unknown): unknown[] => {
    const o = b as { items?: unknown; threads?: unknown } | null;
    return Array.isArray(o?.items) ? o.items : Array.isArray(o?.threads) ? o.threads : [];
  };
  const needsYouStore = createNeedsYouStore(createPushFiles(join(opts.dataDir, "needs-you")), (m) => console.error(m));
  const needsYou = createNeedsYou({
    store: needsYouStore,
    decidedMessages: () => d.wolfMessages.decidedIds(),
    readWolves: async () => {
      const r = await d.relay().readWolves((w) => [`/v1/wolves/${encodeURIComponent(w)}/cards`, `/v1/threads?wolf=${encodeURIComponent(w)}`]);
      const answers = new Map<string, { cards: unknown[]; threads: unknown[] }>();
      for (const [name, b] of r.answers) answers.set(name, { cards: (b[0] as { cards?: unknown[] } | null)?.cards ?? [], threads: threadList(b[1]) });
      return { answers, unavailable: r.unavailable, wolves: r.wolves };
    },
    pendingRequests: () => [...approvals.list({ status: "pending" }), ...toolAsks(() => d.connections().asks.requests("pending"), [])],
    toolAskIds: () => toolAsks(() => d.connections().asks.cardKeys(), new Set<string>()),
    existing: (ids) => {
      try {
        const all = loadWorkState(roots);
        return new Set(ids.filter((id) => all.has(id as never)));
      } catch {
        return new Set(ids);
      }
    },
    titleOf: (ids) => {
      const out = new Map<string, string>();
      try {
        const all = loadWorkState(roots);
        for (const id of ids) {
          const t = (all.get(id as never) as { title?: unknown } | undefined)?.title;
          if (typeof t === "string" && t) out.set(id, t);
        }
      } catch {
        /* a missing title is shown as the id */
      }
      return out;
    },
    loopAttention: d.loopAttention,
    loopRun: d.loopRun,
    now: opts.now,
  });
  /** F7-8: ask the assignee's machine to push its pooled observations for `itemId`, then report what the hub holds. A machine that cannot answer is a warning, never an error. */
  async function flushObservations(itemId: string): Promise<FlushWorkObservationsResponse> {
    const item = loadWorkState(roots).get(itemId as never) as { assignee?: string } | undefined;
    if (!item) throw new HubError("not_found", `no work item ${itemId}`);
    const before = await workObservations.read(itemId);
    const warn = (code: FlushWarning["code"], message: string): FlushWorkObservationsResponse => ({
      flushed: 0,
      stored: before.observations.length,
      warning: { code, message, pending: before.pending },
    });
    const wolf = item.assignee;
    if (!wolf || wolf === OWNER_ASSIGNEE) return warn("no_assignee", "the item has no wolf assignee to flush");
    const host = (registry.list("wolves") as { name: string; host?: string }[]).find((w) => w.name === wolf)?.host;
    if (!host) return warn("wolf_offline", `wolf ${wolf} is not on a connected machine; its pending observations stay with it`);
    const out = await d.commandHub().run(host, { kind: "observations.flush", args: { workId: itemId, wolf } });
    const after = await workObservations.read(itemId);
    const done = (flushed: number): FlushWorkObservationsResponse => ({ flushed, stored: after.observations.length });
    if (out.body.ok) return done(Math.max(0, Number((out.body.data as { pushed?: unknown } | undefined)?.pushed) || 0));
    const w = (code: FlushWarning["code"], message: string): FlushWorkObservationsResponse => ({
      flushed: 0,
      stored: after.observations.length,
      warning: { code, message, pending: after.pending },
    });
    switch (out.body.code) {
      case "not_sent_offline":
        return w("wolf_offline", `the machine of wolf ${wolf} is offline; its pending observations stay with it`);
      case "timeout":
        return w("flush_timeout", `the machine of wolf ${wolf} did not answer in time; the flush may still land`);
      case "not_sent_unsupported":
        return w("flush_unsupported", `the machine of wolf ${wolf} cannot flush observations (update its workerd)`);
      default:
        return w("flush_failed", out.body.message ?? "the flush failed");
    }
  }
  /** F7-9: the graduation job. Busy detection asks the assignee's machine; anything but a clear yes is "not busy", with a warning on the status. */
  const graduationJobs = createGraduationJobs({
    roots,
    dataDir: opts.dataDir,
    now: () => new Date(opts.now?.() ?? Date.now()),
    ttlMs: opts.graduationPreviewTtlMs,
    maxQueued: opts.graduationMaxQueued,
    onSettled: (itemId, status) => bus.graduationUpdated({ itemId, status }, itemDomain(itemId)),
    clearObservations: async (ids) => {
      for (const i of ids) await workObservations.clear(i);
    },
    settings: () => kbSettings.effective().graduation,
    engine: (tier) => (opts.curator?.createEngine ? opts.curator.createEngine() : graduationEngine(tier, opts.curator?.modelsFile)),
    lane: async () => (d.curator() ? d.curator()!.pause() : () => undefined),
    flush: (id) => flushObservations(id),
    observations: workObservations,
    busy: async (itemId, wolf) => {
      if (wolf === OWNER_ASSIGNEE) return { busy: false };
      const host = graduationHolders(wolf, OWNER_ASSIGNEE, registry.list("wolves") as { name: string; host?: string }[])[0]?.host;
      if (!host) return { busy: false, warning: `wolf ${wolf} is offline (no machine): its live thread was not checked` };
      const out = await d.commandHub().run(host, { kind: "graduation.busy", args: { workId: itemId, wolf } });
      if (out.body.ok) {
        const r = out.body.data as { busy?: boolean; reason?: string } | undefined;
        return { busy: r?.busy === true, ...(r?.reason ? { reason: r.reason } : {}) };
      }
      switch (out.body.code) {
        case "not_sent_offline":
          return { busy: false, warning: `the machine of wolf ${wolf} is offline: its live thread was not checked` };
        case "timeout":
          return { busy: false, warning: `the machine of wolf ${wolf} did not answer the busy check in time` };
        case "not_sent_unsupported":
          return { busy: false, warning: `the machine of wolf ${wolf} cannot report a busy thread (update its workerd)` };
        default:
          return { busy: false, warning: `busy check failed: ${out.body.message ?? "unknown"}` };
      }
    },
  });
  /** The KB domains `id` may read: undefined = all (console/operator/browser identities); a worker token: the domains its host's active wolves subscribe to. */
  function readableDomains(id: AuthIdentity): Set<string> | undefined {
    if (id.kind !== "worker") return undefined;
    const out = new Set<string>();
    for (const w of registry.list("wolves") as { host?: string; domains?: string[]; status?: string }[]) {
      if (id.hostId !== undefined && w.host === id.hostId && w.status === "active") for (const d of w.domains ?? []) out.add(d);
    }
    return out;
  }
  /** The query parameters GET /v1/work knows (`workspace` is the v1 name of `domain`); anything else is a 400. */

  /** KB sync reads: a worker token sees only the domains its host's wolves subscribe to; console/browser tokens see all. */
  function requireKbDomain(id: AuthIdentity | undefined, domain: string): void {
    if (!id || id.kind !== "worker") return;
    // Active wolves only, the same set as readableDomains: a paused or retired wolf's domain is not readable.
    if (!readableDomains(id)?.has(domain)) throw new HubError("forbidden", "this worker is not subscribed to that KB domain");
  }

  /** Domains this caller may read: every domain of the hub's KB copy for console/browser/owner tokens; a worker token only its host's subscribed ones. */
  function readableKbDomains(id: AuthIdentity | undefined): string[] {
    const all = listDomainDirs(roots.kbBase);
    if (!id || id.kind !== "worker") return all;
    return all.filter((d) => {
      try {
        requireKbDomain(id, d);
        return true;
      } catch {
        return false;
      }
    });
  }
  /** Decide one request (shared by the single and batch routes). Runs inside writeWork; throws HubError. */
  function decideRequestOnce(
    rid: string,
    action: "approve" | "reject",
    by: { actor: string; device: string },
    reason?: string,
    staged?: Parameters<typeof approvals.approve>[2],
  ) {
    if (action === "approve") {
      // A reassign lands only on a wolf that may write items on the workspace (owner-reserved `owner` excepted).
      const pending = approvals.get(rid);
      const subject = pending.kind === "reassign" ? loadWorkState(roots).get(pending.workId as never) : undefined;
      if (subject && pending.target && pending.target !== OWNER_ASSIGNEE) {
        const roles = registry.rolesOf(pending.target);
        const role = roles && Object.hasOwn(roles, String(subject.domain)) ? roles[String(subject.domain)] : undefined;
        if (role === undefined || !roleCan(role, "write-items"))
          throw new HubError(
            "invalid_request",
            `wolf ${JSON.stringify(pending.target).slice(0, 60)} has no role that writes items on workspace ${JSON.stringify(String(subject.domain)).slice(0, 60)}`,
          );
      }
    }
    const current = approvals.get(rid);
    if (current.kind === "tool_call") throw new HubError("invalid_request", `request ${rid} is a tool call, which is decided in the ask store`);
    if (current.kind === "message") {
      // Approve and reject of a message request are the message's own decision (the one decision point).
      if (current.status !== "pending") {
        d.wolfMessages.reconcile(); // a message a crash left open behind its decided request
        throw new HubError("invalid_request", `request ${rid} is already ${current.status}`);
      }
      d.wolfMessages.decideMessage(current.messageId, action === "approve" ? "sent" : "declined", by, reason);
      return approvals.get(rid) as typeof current;
    }
    return action === "approve" ? approvals.approve(rid, by, staged) : approvals.reject(rid, by, reason);
  }
  /** Events after a decision: request changed, requestDecided, graduate-job clear and work-graduated. */
  async function announceRequestDecided(done: ReturnType<typeof decideRequestOnce>) {
    if (done.kind === "message") {
      bus.emit({ type: "work-request-changed", requestId: done.id, kind: done.kind, status: done.status });
      bus.requestDecided(done);
      d.messageDecided(done.messageId);
      return;
    }
    bus.emit({ type: "work-request-changed", requestId: done.id, itemId: done.workId, kind: done.kind, status: done.status });
    const doneDomain = itemDomain(done.workId);
    bus.requestDecided(done, doneDomain);
    if (done.kind === "graduate" && done.status === "approved") await graduationJobs.clear(done.workId).catch(() => undefined);
    workRev.n++;
    bus.graphChanged(["work-item"]); // a decision changes the graph: bust the cache, tell consoles
    if (done.kind === "graduate" && done.status === "approved")
      announceGraduated(
        done.workId,
        (done.preview?.contributions ?? []).map((c) => c.id),
        doneDomain,
      );
  }
  /** Events and commands after a direct send or decline. */
  async function announceMessageDecided(out: { message: { id: string }; request?: ReturnType<typeof decideRequestOnce> }) {
    if (out.request) await announceRequestDecided(out.request);
    else d.messageDecided(out.message.id);
  }
  return {
    announceMessageDecided,
    announceGraduated,
    needsYou,
    needsYouStore,
    flushObservations,
    graduationJobs,
    readableDomains,
    requireKbDomain,
    readableKbDomains,
    decideRequestOnce,
    announceRequestDecided,
  };
}
