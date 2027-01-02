/**
 * Feature threads: open one for a work item, hand work off to it (worktree, opener, brief), end-of-feature, and the thread bridges.
 */
import { randomUUID } from "node:crypto";
import { DEFAULT_THREAD_SETTINGS, shipsWithoutCard, type ThreadAutonomy, type ThreadSettings, type AnyThreadSummary } from "@wolfpack/protocol";
import { memory } from "../adapters/memory.js";
import { hub as hubPort } from "../adapters/hub.js";
import { HttpError } from "../http-error.js";
import { workspace } from "../adapters/workspace.js";
import { ThreadRuntime, type WolfEventDraft } from "./thread.js";
import type { Children } from "../children/children.js";
import { cwdMoveNote } from "../children/child-text.js";
import { endOfFeatureText, mergeTarget } from "./end-of-feature.js";
import type { HandoffPreview } from "../cards/handoff-rows.js";
import { AUTOSHIP_KEY, BRANCH_BASE_KEY, readDirective } from "./body-directives.js";
import { prUrlOf } from "./thread-review-tool.js";
import { withThreadMessageMarker } from "./thread-message-marker.js";
import {
  type SavedThread,
  claimEndOfFeature,
  releaseEndOfFeature,
  featureInfo,
  featureThreadId,
  loadThreads,
  removeThread,
  saveThread,
  settingsOfSaved,
} from "./threads.js";
import { type Workspace } from "@wolfpack/workspaces";
import type { WolfServerOptions } from "../lifecycle/options.js";
import type { ThreadRegistry } from "./thread-registry.js";
import type { GraduationHost } from "../graduation/graduation-ops.js";
import type { FocusOps } from "../focus/focus-ops.js";
import type { SettingsOps } from "../lifecycle/settings-ops.js";
import type { WorkspaceWiring } from "../workspace/workspace-wiring.js";
const { gitOk } = workspace();

import type { FocusStore } from "../ports/focus-store.js";

/** A feature thread starts hands-off: it ships its tasks and merges its own pull request without asking. */
const NEW_FEATURE_AUTONOMY: ThreadAutonomy = "hands-off";

export interface FeatureHandoffDeps {
  focusStore: FocusStore;
  name: string;
  opts: WolfServerOptions;
  threads: Map<string, ThreadRuntime>;
  homeId: string;
  emit(draft: WolfEventDraft): void;
  subagents(): Children | undefined;
  registry: ThreadRegistry;
  grad: GraduationHost;
  focus: FocusOps;
  settings: SettingsOps;
  ws: WorkspaceWiring;
}

/** Feature threads: opening one for a work item, handing work to it, its end-of-feature turn, and the tools' thread bridges. */
export class FeatureHandoff {
  private readonly opening = new Map<string, Promise<{ summary: AnyThreadSummary; created: boolean }>>();

  constructor(private readonly d: FeatureHandoffDeps) {}

  /** Give the tool bridges their host: the handoff tools (thread_open, threads_list), ask_revise, ask_withdraw and thread_review. */
  installBridges(): void {
    const opts = this.d.opts;
    if (opts.threadBridge) {
      const work = () => this.d.opts.work ?? {};
      const domainOf = (id: string) => /^work-([^-]+)-/.exec(id)?.[1] ?? "";
      opts.threadBridge.host = {
        threadOf: (cid) => {
          const t = [...this.d.threads.values()].find((x) => String(x.conv.id) === String(cid));
          return t ? { id: t.summary.id, kind: t.summary.kind } : undefined;
        },
        item: async (id) => {
          if (!memory().isWorkId(id)) return { ok: false, message: "malformed work item id" };
          const r = await memory().fetchWorkItem(id, work());
          if (r.kind === "ok") {
            const finished = Boolean(r.item.archived || r.item.graduated) || ["shipped", "live", "cancelled"].includes(r.item.stage ?? "");
            return {
              ok: true,
              title: r.item.title || id,
              ...(r.item.kind ? { kind: r.item.kind } : {}),
              domain: r.item.domain || domainOf(id),
              ...(finished ? { finished } : {}),
            };
          }
          if (r.kind === "not_found") return { ok: false, message: "no such work item", gone: true };
          if (r.kind === "error") return { ok: false, message: r.message };
          return { ok: true, title: id, domain: domainOf(id) };
        },
        handoffPreview: (id) => this.handoffPreview(id),
        open: async (id, firstPrompt, openerThreadId, approved) => {
          const r = await this.openFeatureThread(id);
          return { ...(await this.handoff(r, { firstPrompt, openerThreadId, approved })), created: r.created };
        },
        handoffState: (workId, needle) => {
          const id = featureThreadId(this.d.name, workId);
          const t = this.d.threads.get(id);
          // A thread that moved into its worktree has a note before the pointer.
          if (t) return t.summary.closed ? "closed" : t.hasInput(needle) ? "started" : "exists";
          // On file but not attached: its messages cannot be read.
          return this.d.opts.den && loadThreads(this.d.opts.den).some((s) => s.id === id) ? "unknown" : "none";
        },
        handoffThread: async (workId) => {
          const t = this.d.threads.get(featureThreadId(this.d.name, workId));
          if (!t) return undefined;
          const branch = (await this.d.registry.workspaceOf(t))?.branch;
          return { id: t.summary.id, ...(branch ? { branch } : {}) };
        },
        handoffCardOpen: (workId) =>
          this.d.threads
            .get(this.d.homeId)
            ?.cards.raisedCards()
            .some((p) => p.card.tool === "thread_open" && p.card.fields[0]?.label.startsWith(`Hand off ${workId} `)) ?? false,
        featureThreads: () => {
          const saved = this.d.opts.den ? loadThreads(this.d.opts.den) : []; // once per call, not per row
          return [...this.d.threads.values()]
            .filter((t) => t.summary.kind === "feature")
            .map((t) => ({ ...t.threadSummary(), ...this.baseRefOf(t.summary.id, saved) }));
        },
        // "steer": an idle thread starts a turn, a busy one has the text steered into the running turn (never interrupted).
        message: async (workId, text) => {
          const t = this.d.threads.get(featureThreadId(this.d.name, workId));
          if (!t) throw new HttpError("not_found", `${workId} has no feature thread; open one with thread_open first`);
          await this.d.grad.assertOpen(t);
          return (await t.submit(withThreadMessageMarker(text, { from: "home", to: workId }), "steer", [], { origin: "agent" })).disposition;
        },
        // To the opener's home thread (the home that handed the feature off), else the home thread; also a note on the feature.
        reportHome: async (fromConversationId, text) => {
          const from = [...this.d.threads.values()].find((x) => String(x.conv.id) === String(fromConversationId));
          const workId = from?.summary.kind === "feature" ? from.summary.boundWorkItem : undefined;
          if (!from || !workId) throw new HttpError("invalid_request", "report_home works from a feature thread only");
          const home = this.d.threads.get(this.d.homeId);
          let target = from.summary.openerThreadId ? this.d.threads.get(from.summary.openerThreadId) : undefined;
          let fellBack = false;
          if (target) {
            try {
              await this.d.grad.assertOpen(target);
            } catch {
              target = undefined;
            } // a closed opener cannot take a report
          }
          if (!target) {
            target = home;
            fellBack = Boolean(from.summary.openerThreadId);
          }
          if (!target) throw new HttpError("engine_error", "this wolf has no home thread to report to");
          await this.d.grad.assertOpen(target);
          const suffix = fellBack ? " (opener thread gone, delivered to home)" : "";
          await target.submit(
            withThreadMessageMarker(`Report from ${workId}: ${text}${suffix}`, {
              from: workId,
              to: "home",
              ...(fellBack ? { fallback: "opener-gone" as const } : {}),
            }),
            "steer",
            [],
            { origin: "agent" },
          );
          const noted = await this.noteOnFeature(workId, `Report home: ${text}`);
          return { to: target.summary.id, noted, fellBack };
        },
      };
    }
    if (opts.askBridge) {
      // Ids compare as strings (a conversation id may be a number). Threads are registered before their conversation can run a turn,
      // so the only fail-open window is attach() itself; no fail-closed branch, it would wedge a thread whose attach failed.
      const threadOf = (cid: string) => [...this.d.threads.values()].find((t) => String(t.conv.id) === String(cid));
      opts.askBridge.host = {
        reviseTarget: (cid, callId) => threadOf(cid)?.reviseTarget(callId) ?? { problem: "ask_revise: this conversation has no questionnaire." },
        withdrawProblem: (cid, callId) => {
          const t = threadOf(cid);
          return t ? t.cards.withdrawProblem(callId) : "ask_withdraw: this conversation has no questionnaire.";
        },
        isChild: (cid) => threadOf(cid)?.isChild === true,
      };
    }
    if (opts.threadReviewBridge) {
      opts.threadReviewBridge.host = {
        facts: async (cid, workId) => {
          const caller = [...this.d.threads.values()].find((c) => String(c.conv.id) === String(cid));
          if (caller?.summary.kind !== "home") return { refusal: "thread_review is for the home thread only." };
          const t = this.d.threads.get(featureThreadId(this.d.name, workId));
          if (!t) return undefined;
          const { lastReply, openAsks } = t.reviewView();
          const summary = await this.d.registry.withWorkspace(t.threadSummary());
          const lastCommit = summary.workspace?.isWorktree
            ? (
                await gitOk(summary.workspace.path, ["log", "-1", "--format=%h %s"]).catch((e) => {
                  this.d.opts.onError?.(e);
                  return "";
                })
              ).trim()
            : "";
          const target = mergeTarget({ baseRef: this.baseRefOf(t.summary.id).baseRef, workspaceBase: (await this.d.registry.locate(t))?.base });
          return {
            ...(target ? { mergeTarget: target } : {}),
            status: summary.status ?? "idle",
            ...(lastCommit ? { lastCommit } : {}),
            ...this.baseRefOf(t.summary.id),
            ...(shipsWithoutCard(t.settings.autonomy) ? { autoship: true } : {}),
            ...(summary.workspace?.branch ? { branch: summary.workspace.branch } : {}),
            ...(summary.openerThreadId ? { openerThreadId: summary.openerThreadId } : {}),
            openedByCaller: summary.openerThreadId === caller.summary.id,
            ...(summary.closed ? { closed: true } : {}),
            ...(lastReply ? { lastReply } : {}),
            openAsks,
          };
        },
      };
    }
  }

  /** What a hand-off will really do: a new thread's defaults, or an existing thread's own setting and branch. */
  private async handoffPreview(workId: string): Promise<HandoffPreview> {
    const threadId = featureThreadId(this.d.name, workId);
    const saved = this.d.opts.den ? loadThreads(this.d.opts.den).find((s) => s.id === threadId) : undefined;
    const live = this.d.threads.get(threadId);
    const thread = saved?.workspace ? "worktree" : saved || live ? "bare" : undefined;
    let autonomy = live?.settings.autonomy ?? (saved ? settingsOfSaved(saved).autonomy : NEW_FEATURE_AUTONOMY);
    // With its own worktree already, neither directive is applied again (prepareHandoff).
    if (thread === "worktree") {
      const from = saved!.baseRef?.replace(/^origin\//, "");
      return { ...(from ? { baseRef: from } : {}), autoship: false, autonomy, thread };
    }
    const base = await this.branchBaseOf(workId);
    const auto = await this.autoshipOf(workId);
    if (auto.on && autonomy === "ask") autonomy = "auto-ship";
    const notice = base.notice ?? (auto.problem ? `auto-ship not read: ${auto.problem}` : undefined);
    return { ...(base.ref ? { baseRef: base.ref } : {}), autoship: auto.on, autonomy, ...(thread ? { thread } : {}), ...(notice ? { notice } : {}) };
  }

  /** Open (or return) the feature thread for a work item: an ownerless conversation bound to the feature. */
  openFeatureThread(workItemId: string): Promise<{ summary: AnyThreadSummary; created: boolean }> {
    const pending = this.opening.get(workItemId);
    // A waiter did not create the thread: only the call that ran the opener may discard it, and only that call answers 201.
    if (pending) return pending.then((r) => ({ ...r, created: false }));
    const p = (async () => {
      const id = featureThreadId(this.d.name, workItemId);
      const have = this.d.threads.get(id);
      if (have) return { summary: await this.d.registry.withWorkspace(have.threadSummary()), created: false };
      const host = this.d.opts.conversations;
      if (!host || !this.d.opts.den) throw new HttpError("invalid_request", "this wolf cannot host feature threads");
      if (!memory().isWorkId(workItemId)) throw new HttpError("invalid_request", "malformed work item id");
      const info = await featureInfo(workItemId, this.d.opts.work ?? {});
      const den = this.d.opts.den;
      const onError = (e: unknown) => this.d.opts.onError?.(e);
      const conv = await host.create();
      const summary: AnyThreadSummary = {
        id,
        wolf: this.d.name,
        kind: "feature",
        title: info.title,
        boundWorkItem: workItemId,
        settings: { ...DEFAULT_THREAD_SETTINGS, autonomy: NEW_FEATURE_AUTONOMY },
      };
      // Registry first: a crash after this leaves a thread wolfd re-attaches, never a focus nobody owns.
      saveThread(den, { id, conversationId: conv.id, kind: "feature", workItemId, title: info.title, autonomy: NEW_FEATURE_AUTONOMY }, onError);
      let t: ThreadRuntime | undefined;
      try {
        this.d.focusStore.bindFeature(id, { workId: workItemId, domain: info.domain });
        t = this.d.registry.makeThread(summary, conv);
        await t.attach();
        this.d.settings.mirrorAutoShip(t); // the extension reads the per-conversation file, not the registry: write it now, not at the next boot
      } catch (e) {
        this.d.threads.delete(id);
        await t?.close().catch(() => {});
        try {
          this.d.focusStore.unbind(id);
        } catch {
          /* best effort */
        }
        try {
          removeThread(den, id, onError);
        } catch {
          /* best effort */
        }
        throw e;
      }
      this.d.emit({ type: "thread-status", threadId: id, status: t.status() });
      return { summary: await this.d.registry.withWorkspace(t.threadSummary()), created: true };
    })().finally(() => this.opening.delete(workItemId));
    this.opening.set(workItemId, p);
    return p;
  }

  /**
   * A handoff to a feature thread (opened or reused by openFeatureThread, which is not held while this runs): first its own feature
   * worktree (created once, reused after), then the opener (the first one stays), then the brief submitted with whenBusy "steer":
   * an idle thread starts a turn, a mid-turn one has the brief steered into the running turn. submit returns when the turn has
   * started (or the steer was accepted), not when it ends. A failure before the brief leaves nothing half-open: a thread this
   * call created is discarded, so a retry starts clean.
   */
  async handoff(
    open: { summary: AnyThreadSummary; created: boolean },
    h: { firstPrompt?: string | undefined; openerThreadId?: string | undefined; approved?: HandoffPreview | undefined },
  ): Promise<AnyThreadSummary> {
    const id = open.summary.id;
    const t = this.d.registry.checkThread(id);
    await this.d.grad.assertOpen(t);
    let moved: Workspace | undefined;
    let notice: string | undefined;
    try {
      ({ moved, notice } = await this.prepareHandoff(t, h));
    } catch (e) {
      if (open.created) {
        this.d.threads.delete(id);
        await t.close().catch(() => {});
        const den = this.d.opts.den;
        if (den) {
          try {
            this.d.focusStore.unbind(id);
          } catch {
            /* best effort */
          }
          try {
            removeThread(den, id, (err) => this.d.opts.onError?.(err));
          } catch {
            /* best effort */
          }
        }
        this.d.grad.forgetCloseCheck(id);
        // Same event as removeThread: the console already showed the thread when it was opened.
        this.d.emit({ type: "thread-updated", thread: { ...t.threadSummary(), closed: true } });
      }
      throw e instanceof HttpError ? e : new HttpError("engine_error", `could not prepare the feature worktree: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (h.firstPrompt) {
      // An existing thread that just moved into its worktree has to be told: its prompt still names the old cwd.
      const note = moved && !open.created ? cwdMoveNote(moved) : "";
      await t.submit(note + h.firstPrompt, "steer", [], { origin: "system" });
    }
    this.d.emit({ type: "thread-updated", thread: t.threadSummary() });
    const summary = await this.d.registry.withWorkspace(t.threadSummary());
    return h.firstPrompt ? { ...summary, handoff: { accepted: true, ...(notice ? { notice } : {}) } } : summary;
  }

  /** Append a progress note to a work item through the Work API; false when it could not be written. */
  async noteOnFeature(workId: string, note: string): Promise<boolean> {
    const hub = hubPort().work(this.d.opts.work ?? {}, 3000, this.d.name);
    if (!hub) return false;
    try {
      // A note is a Record line of kind change (02 section 3), appended under the wolf's Bearer token.
      const line = {
        at: new Date().toISOString(),
        src: this.d.name,
        kind: "change" as const,
        text: note.replace(/\s+/g, " ").trim().slice(0, 240),
        ids: [`note-${randomUUID()}`],
      };
      await hub.work.appendRecord({ path: { id: workId }, body: { lines: [line] } });
      return true;
    } catch {
      return false;
    }
  }

  /** The `branch-base:` ref of a feature (its own document, else its initiative's); undefined when absent or the Work API cannot be read (today's behaviour: cut from the home branch). */
  async branchBaseOf(workId: string | undefined): Promise<{ ref?: string; notice?: string }> {
    const r = await this.directiveOf(workId, BRANCH_BASE_KEY);
    if (r.problem === undefined) return r.value ? { ref: r.value } : {};
    this.d.opts.onError?.(new Error(`branch-base of ${workId} not read: ${r.problem}`));
    return { notice: `branch-base not read: ${r.problem}; using home branch` };
  }

  /** A directive line of a feature (its own document, else its initiative's). `problem` is set when the Work API failed (an unconfigured API or a missing item is just "absent"). */
  async directiveOf(workId: string | undefined, key: string): Promise<{ value?: string; problem?: string }> {
    if (!workId) return {};
    const work = this.d.opts.work ?? {};
    const own = await memory().fetchWorkItem(workId, work);
    if (own.kind === "error") return { problem: own.message };
    if (own.kind !== "ok") return {};
    const direct = readDirective(own.body, key);
    if (direct || !own.item.partOf) return direct ? { value: direct } : {};
    const parent = await memory().fetchWorkItem(own.item.partOf, work);
    if (parent.kind === "error") return { problem: parent.message };
    const v = parent.kind === "ok" ? readDirective(parent.body, key) : undefined;
    return v ? { value: v } : {};
  }

  /**
   * `autoship: tasks` in the feature's document turns the thread's own auto-ship setting on, once, when the thread is first
   * handed off. The extension reads that setting per thread (mirrorAutoShip), so no other thread is affected and the owner
   * can still flip it in the composer. No line = the setting stays as it is (confirm card).
   */
  async autoshipOf(workId: string | undefined): Promise<{ on: boolean; problem?: string }> {
    const r = await this.directiveOf(workId, AUTOSHIP_KEY);
    return { on: r.value?.toLowerCase() === "tasks", ...(r.problem ? { problem: r.problem } : {}) };
  }

  async applyAutoshipDirective(t: ThreadRuntime, workId: string | undefined, approved?: boolean): Promise<void> {
    if (shipsWithoutCard(t.settings.autonomy) || !(approved ?? (await this.autoshipOf(workId)).on)) return;
    const next: ThreadSettings = { ...t.settings, autonomy: "auto-ship" };
    this.d.settings.persistSettings(t, next);
    await t.applySettings(next);
    this.d.settings.mirrorAutoShip(t);
    this.d.emit({ type: "thread-updated", thread: t.threadSummary() });
  }

  /**
   * The last task of a feature shipped from its own thread: a visible turn tells the thread to push, open the PR, merge it into the merge target with scripts/merge-green.mjs (never stable),
   * get one review, note the PR and report home. Any other thread (home, another feature) is left alone.
   */
  async endOfFeature(t: ThreadRuntime, featureId: string): Promise<void> {
    if (t.summary.kind !== "feature" || t.summary.boundWorkItem !== featureId || t.summary.closed) return;
    const den = this.d.opts.den;
    const onError = (e: unknown) => this.d.opts.onError?.(e);
    // Once per feature: a second ship, a retry or a restart finds the flag (or a PR url already in the notes) and stops.
    const rec = await memory().readWorkRecord(featureId, this.d.opts.work ?? {});
    if (rec.kind === "ok" && prUrlOf(rec.value.log)) return;
    if (den && !claimEndOfFeature(den, t.summary.id, onError)) return;
    const where = await this.d.registry.locate(t);
    const base = mergeTarget({ baseRef: this.baseRefOf(t.summary.id).baseRef, workspaceBase: where?.base });
    const branch = (await this.d.registry.workspaceOf(t))?.branch;
    if (!base || !branch) {
      const what = !branch ? "its own branch" : "the base branch";
      onError(new Error(`end of feature ${featureId}: ${what} of thread ${t.summary.id} could not be found; no pull request was started`));
      if (den) releaseEndOfFeature(den, t.summary.id, onError);
      await t.submit(
        `Every task of ${featureId} has shipped, but wolfd could not find ${what} for this thread, so it did not start the pull request. Call report_home to say so; the owner will open it.`,
        "steer",
        [],
        { origin: "system" },
      );
      return;
    }
    try {
      await t.submit(endOfFeatureText(featureId, base, branch, t.settings.autonomy), "steer", [], { origin: "system" });
    } catch (e) {
      if (den) releaseEndOfFeature(den, t.summary.id, onError);
      throw e;
    }
  }

  /** The `branch-base:` ref a feature thread was cut from, when it was. */
  baseRefOf(threadId: string, saved?: SavedThread[]): { baseRef?: string } {
    const rows = saved ?? (this.d.opts.den ? loadThreads(this.d.opts.den) : []);
    const ref = rows.find((s) => s.id === threadId)?.baseRef;
    return ref ? { baseRef: ref } : {};
  }

  /**
   * The worktree, then the opener. Only a real handoff (one with a brief) moves the thread into a worktree; an opener alone is
   * just recorded. Returns the workspace when this call created it (the thread's cwd moved). If the opener cannot be recorded
   * after the worktree was made, the worktree, its branch and the saved workspace are removed again so a retry starts clean.
   */
  async prepareHandoff(
    t: ThreadRuntime,
    h: { firstPrompt?: string | undefined; openerThreadId?: string | undefined; approved?: HandoffPreview | undefined },
  ): Promise<{ moved: Workspace | undefined; notice?: string }> {
    const den = this.d.opts.den;
    const onError = (e: unknown) => this.d.opts.onError?.(e);
    const id = t.summary.id;
    const lookup = () => (den ? loadThreads(den, onError).find((s) => s.id === id) : undefined);
    if (!lookup()) throw new HttpError("engine_error", `thread ${id} is not in the thread registry`); // nothing is created before this check
    // What the owner approved is used as shown, never read again.
    const seen = h.approved;
    const base: { ref?: string; notice?: string } =
      h.firstPrompt && !lookup()?.workspace ? (seen ? { ref: seen.baseRef } : await this.branchBaseOf(lookup()?.workItemId)) : {};
    const made = h.firstPrompt ? await this.d.subagents()?.ensureFeatureThreadWorkspace(id, base.ref) : undefined;
    if (made?.created) this.d.ws.invalidateContexts();
    if (made?.created) await this.applyAutoshipDirective(t, lookup()?.workItemId, seen?.autoship).catch((e) => onError(e));
    try {
      if (h.openerThreadId && !t.summary.openerThreadId) {
        await this.d.opts.beforeOpenerSave?.(id);
        const saved = lookup(); // re-read: the worktree step rewrote the record
        if (!saved || !den) throw new HttpError("engine_error", `thread ${id} vanished from the thread registry`);
        saveThread(den, { ...saved, openerThreadId: h.openerThreadId }, onError);
        t.summary.openerThreadId = h.openerThreadId;
      }
    } catch (e) {
      if (made?.created) {
        await this.d.subagents()?.undoFeatureThreadWorkspace(id, made.ws);
        this.d.ws.invalidateContexts();
      }
      throw e;
    }
    return { moved: made?.created ? made.ws : undefined, ...(base.notice ? { notice: base.notice } : {}) };
  }
}
