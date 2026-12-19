/**
 * Thread focus, settings and model views: moving a focus, the presence rows, model picks, persisted settings.
 */
import { type ThreadSettings, type ThreadSettingsResponse } from "@wolfpack/protocol";
import { memoryActionsFor } from "../memory/actions.js";
import { memory } from "./adapters/memory.js";
import { hub as hubPort } from "./adapters/hub.js";
import { focusThread } from "./focus.js";
import { PRESENCE_MAX_THREADS, type PresenceFocus, type PresenceThread } from "@wolfpack/protocol";
import { HttpError } from "./http-error.js";
import { ActivityTap } from "./activity-tap.js";
import { workspace } from "./adapters/workspace.js";
import { ThreadRuntime, type WolfEventDraft } from "./thread.js";
import { effectiveThreadModel } from "./thread-model-resolve.js";
import { saveHomeSettings, setThreadSettings } from "./threads.js";
import type { WolfServerOptions } from "./options.js";
import type { FocusStore } from "./ports/focus-store.js";
const { writeThreadAutoShip } = memory();

export interface FocusOpsDeps {
  name: string;
  opts: WolfServerOptions;
  threads: Map<string, ThreadRuntime>;
  emit(draft: WolfEventDraft): void;
  focusStore: FocusStore;
}

/** A thread's focus, settings and model views: what the thread routes read and write about one thread. */
export class FocusOps {
  constructor(private readonly d: FocusOpsDeps) {}

  /** Move a thread's focus (PUT focus and the switch card's Yes): writes it, then announces `thread-updated` and `thread.focus-changed`. */
  async moveFocus(t: ThreadRuntime, body: { workspace?: string; itemId?: string }): Promise<void> {
    const den = this.d.opts.den;
    if (!den) throw new HttpError("memory_unavailable", "this wolf has no den to keep a focus in");
    const prevItem = this.d.focusStore.get(t.summary.id)?.itemId ?? null;
    await memoryActionsFor(den)?.stampThread?.(t.summary.id).catch(() => undefined); // entries written so far keep the old focus
    await focusThread({
      den,
      store: this.d.focusStore,
      work: this.d.opts.work ?? {},
      threadId: t.summary.id,
      ...(t.summary.kind === "feature" && t.summary.boundWorkItem ? { threadFeature: t.summary.boundWorkItem } : {}),
      ...(body.workspace !== undefined ? { workspace: body.workspace } : {}),
      ...(body.itemId !== undefined ? { itemId: body.itemId } : {}),
    });
    this.d.emit({ type: "thread-updated", thread: t.threadSummary() });
    this.emitFocusChanged(t, prevItem);
  }

  /** Clear a thread's focus (DELETE focus): announces `thread-updated` and `thread.focus-changed` only when there was a focus to clear. */
  clearFocus(t: ThreadRuntime): void {
    const prev = this.d.focusStore.get(t.summary.id);
    if (!prev) return;
    this.d.focusStore.set(t.summary.id, null);
    this.d.emit({ type: "thread-updated", thread: t.threadSummary() });
    this.emitFocusChanged(t, prev.itemId ?? null);
  }

  /** Tell the wolf stream a thread's focus moved (`thread.focus-changed`): the new focus as the wire shows it, or null when cleared. */
  emitFocusChanged(t: ThreadRuntime, previousItemId: string | null): void {
    const f = this.d.focusStore.get(t.summary.id);
    const focus = f ? { workspace: f.workspace, itemId: f.itemId ?? null, since: Date.parse(f.since) || Date.now() } : null;
    this.d.emit({ type: "thread.focus-changed", data: { threadId: t.summary.id, focus, previousItemId } });
  }

  /** The thread's focus as the wire shows it: both fields null when it focuses nothing. */
  focusView(t: ThreadRuntime): { workspace: string | null; itemId: string | null } {
    const f = this.d.focusStore.get(t.summary.id);
    return { workspace: f?.workspace ?? null, itemId: f?.itemId ?? null };
  }

  /** Presence rows for /healthz: the busy threads the tap lists, each with its focus, plus idle threads that have one (capped at the presence limit). */
  presenceThreads(tap: ActivityTap): PresenceThread[] {
    const den = this.d.opts.den;
    const focusOf = (id: string): PresenceFocus | undefined => {
      const f = this.d.focusStore.get(id);
      return f ? { workspace: f.workspace, itemId: f.itemId ?? null, since: Date.parse(f.since) || 0 } : undefined;
    };
    const rows: PresenceThread[] = tap.presenceThreads().map((r) => ({ ...r, ...(focusOf(r.id) ? { focus: focusOf(r.id)! } : {}) }));
    const seen = new Set(rows.map((r) => r.id));
    for (const id of this.d.threads.keys()) {
      if (rows.length >= PRESENCE_MAX_THREADS) break;
      const focus = seen.has(id) ? undefined : focusOf(id);
      if (focus) rows.push({ id, focus });
    }
    return rows;
  }

  /** A thread's model must be a coding chat model the hub lists and this wolf's machine can call. Asks the hub as the wolf; with no hub reachable the pick is refused (502), never stored unchecked. */
  async assertPickableModel(m: { provider: string; id: string }): Promise<void> {
    const hub = hubPort().work(this.d.opts.work ?? {}, 5000, this.d.name);
    if (!hub) throw new HttpError("engine_error", "this wolf has no hub configured, so the model cannot be checked");
    let rows;
    try {
      rows = (await hub.models.list({ query: { wolf: this.d.name } })).models;
    } catch (e) {
      throw new HttpError("engine_error", `could not check the model with the hub: ${e instanceof Error ? e.message : String(e)}`);
    }
    const row = rows.find((r) => r.provider === m.provider && r.id === m.id);
    if (!row) throw new HttpError("invalid_request", `${m.provider}/${m.id} is not in the model catalog`);
    if (row.kind !== "chat" || !row.codingChat) throw new HttpError("invalid_request", `${m.provider}/${m.id} cannot drive a coding thread`);
    if (row.reachable === undefined) throw new HttpError("invalid_request", `the hub did not say whether ${m.provider}/${m.id} is reachable from this wolf's machine (hub too old to check reachability)`);
    if (row.reachable !== true) throw new HttpError("invalid_request", `${m.provider}/${m.id} is not reachable from this wolf's machine${row.reason ? ` (${row.reason})` : ""}`);
  }

  /** The model the thread's turns run on and whether the stored pick was passed over (extra fields beside `model`). */
  effectiveModelView(t: ThreadRuntime, stored: { provider: string; id: string } | null): { effective?: { provider: string; id: string }; fallback?: boolean } {
    const tier = t.settings.tier;
    const modelId = this.d.opts.tierModels?.[tier];
    const provider = this.d.opts.tierProviders?.[tier];
    if (!modelId || !provider) return {};
    const r = effectiveThreadModel({ stored, tier: { provider, modelId } });
    return { effective: { provider: r.model.provider, id: r.model.modelId }, fallback: r.fallback };
  }

  settingsResponse(t: ThreadRuntime): ThreadSettingsResponse {
    const models = this.d.opts.tierModels;
    return { ...t.settings, ...(models ? { models } : {}) };
  }

  /** Persist a thread's settings: on its registry entry (feature), else in the home settings file. */
  persistSettings(t: ThreadRuntime, s: ThreadSettings): void {
    const den = this.d.opts.den;
    if (!den) return;
    if (t.summary.kind === "home") saveHomeSettings(den, s);
    else if (!setThreadSettings(den, t.summary.id, s, (e) => this.d.opts.onError?.(e))) throw new HttpError("invalid_request", `thread ${t.summary.id} keeps no settings`);
  }

  /**
   * The extension reads a conversation's auto-ship flag from a file next to its binding (the registry here is wolfd's own
   * copy); written at boot and on every change, so task_done decides per thread, per call.
   */
  mirrorAutoShip(t: ThreadRuntime): void {
    const den = this.d.opts.den;
    if (!den || t.isChild || !/^\d+$/.test(t.conv.id)) return;
    try {
      writeThreadAutoShip(den, Number(t.conv.id), t.settings.autoShip);
    } catch (e) {
      this.d.opts.onError?.(e);
    }
  }
}
