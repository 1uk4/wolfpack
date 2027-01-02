/**
 * Thread focus views: moving a focus and the presence rows. Settings and model views are in settings-ops.ts.
 */
import { memoryActionsFor } from "../../memory/actions.js";
import { focusThread } from "./focus.js";
import { PRESENCE_MAX_THREADS, type PresenceFocus, type PresenceThread } from "@wolfpack/protocol";
import { HttpError } from "../http-error.js";
import { ActivityTap } from "../activity/activity-tap.js";
import { ThreadRuntime, type WolfEventDraft } from "../threads/thread.js";
import type { WolfServerOptions } from "../lifecycle/options.js";
import type { FocusStore } from "../ports/focus-store.js";

export interface FocusOpsDeps {
  name: string;
  opts: WolfServerOptions;
  threads: Map<string, ThreadRuntime>;
  dormant(): ReadonlyMap<string, { closed: boolean }>;
  emit(draft: WolfEventDraft): void;
  focusStore: FocusStore;
}

/** A thread's focus views: what the thread routes read and write about one thread's focus. */
export class FocusOps {
  constructor(private readonly d: FocusOpsDeps) {}

  /** Move a thread's focus (PUT focus and the switch card's Yes): writes it, then announces `thread-updated` and `thread.focus-changed`. */
  async moveFocus(t: ThreadRuntime, body: { workspace?: string; itemId?: string }): Promise<void> {
    const den = this.d.opts.den;
    if (!den) throw new HttpError("memory_unavailable", "this wolf has no den to keep a focus in");
    const prevItem = this.d.focusStore.get(t.summary.id)?.itemId ?? null;
    await memoryActionsFor(den)
      ?.stampThread?.(t.summary.id)
      .catch(() => undefined); // entries written so far keep the old focus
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
    const focused = this.d.focusStore.list();
    const focusOf = (id: string): PresenceFocus | undefined => {
      const f = focused.get(id);
      return f ? { workspace: f.workspace, itemId: f.itemId ?? null, since: Date.parse(f.since) || 0 } : undefined;
    };
    const rows: PresenceThread[] = tap.presenceThreads().map((r) => ({ ...r, ...(focusOf(r.id) ? { focus: focusOf(r.id)! } : {}) }));
    const seen = new Set(rows.map((r) => r.id));
    const dormant = this.d.dormant();
    const inDormant = [...focused.keys()].some((id) => dormant.has(id));
    for (const ids of [this.d.threads, ...(inDormant ? [dormant] : [])]) {
      for (const id of ids.keys()) {
        if (rows.length >= PRESENCE_MAX_THREADS) return rows;
        const focus = seen.has(id) ? undefined : focusOf(id);
        if (!focus) continue;
        seen.add(id);
        rows.push({ id, focus });
      }
    }
    return rows;
  }
}
