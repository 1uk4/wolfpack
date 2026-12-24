// The mock write side of Loops: an in-memory store the mock api reads through, so a save or Run now shows without a reload.
// Real wiring: saveLoop becomes the work update (`useUpdateWork` / `api.work.update`, body {loop, durationMinutes}, If-Match etag) and runNow `POST /v1/work/:id/loop/run`; this file then goes.
import type { LoopItem, LoopSettings, Run } from "../model";

export interface LoopWrite {
  loop: { repeat: string; whenBusy: "parallel" | "wait"; ifOffline: "skip" | "retry"; dropAfterMinutes?: number };
  durationMinutes: number;
}
/** What a not-yet-loop work item brings along (the real write needs none of it: the item already exists). */
export interface LoopItemMeta {
  title: string;
  domain: string;
  assignee: string;
  prompt?: string;
}

interface Store {
  edits: Map<string, LoopWrite>;
  added: Map<string, LoopItem>;
  running: Map<string, Run>;
  enabled: Map<string, boolean>;
  prompts: Map<string, string>;
}
const store: Store = { edits: new Map(), added: new Map(), running: new Map(), enabled: new Map(), prompts: new Map() };

export function resetLoopStore(): void {
  store.edits.clear();
  store.added.clear();
  store.running.clear();
  store.enabled.clear();
  store.prompts.clear();
}

/** The fixture loops plus the store's additions, edits and started runs. */
export function applyStore(base: readonly LoopItem[]): LoopItem[] {
  const all = [...base, ...[...store.added.values()].filter((a) => !base.some((b) => b.id === a.id))];
  return all.map((l) => {
    const e = store.edits.get(l.id);
    const r = store.running.get(l.id);
    return {
      ...l,
      ...(e ? { durationMinutes: e.durationMinutes } : {}),
      loop: {
        ...withoutDrop(l.loop, !!e),
        ...(e ? { repeat: e.loop.repeat, whenBusy: e.loop.whenBusy, ifOffline: e.loop.ifOffline, ...dropOf(e) } : {}),
        ...(store.enabled.has(l.id) ? { enabled: store.enabled.get(l.id)! } : {}),
      },
      ...(r ? { current: r } : {}),
    };
  });
}
function withoutDrop(loop: LoopItem["loop"], edited: boolean): LoopItem["loop"] {
  if (!edited) return loop;
  const { dropAfterMinutes: _gone, ...rest } = loop;
  return rest;
}
/** The saved drop-after wins, and clearing it removes the fixture's. */
function dropOf(e: LoopWrite): { dropAfterMinutes?: number } {
  return e.loop.dropAfterMinutes === undefined ? {} : { dropAfterMinutes: e.loop.dropAfterMinutes };
}

export async function saveLoop(id: string, w: LoopWrite, meta?: LoopItemMeta, now: number = Date.now()): Promise<void> {
  store.edits.set(id, w);
  if (meta) {
    store.added.set(id, {
      id,
      domain: meta.domain,
      title: meta.title,
      assignee: meta.assignee,
      scheduledFor: new Date(now + 3_600_000).toISOString(),
      durationMinutes: w.durationMinutes,
      loop: { repeat: w.loop.repeat, whenBusy: w.loop.whenBusy, ifOffline: w.loop.ifOffline, enabled: true },
      runs7d: { ok: 0, failed: 0, skipped: 0 },
    });
    if (meta.prompt) store.prompts.set(id, meta.prompt);
  }
}

/** Pause or resume. Real wiring: the work update with {loop: {enabled}}. */
export async function setEnabled(id: string, enabled: boolean): Promise<void> {
  store.enabled.set(id, enabled);
}

export async function runNow(id: string, wolf: string, now: number = Date.now()): Promise<void> {
  store.running.set(id, { runId: `${id}-now-${now}`, wolf, status: "running", startedAt: new Date(now).toISOString(), summary: "Started by Run now" });
}

export function storedPrompt(id: string): string | undefined {
  return store.prompts.get(id);
}

export interface NewLoop {
  title: string;
  domain: string;
  wolf: string;
  prompt: string;
  settings: LoopSettings;
}

/** A new enabled loop under the domain's Loops initiative. Real wiring: api.work.create under that initiative with the loop block as the owner; returns the new id. */
export async function createLoop(n: NewLoop, now: number = Date.now()): Promise<string> {
  const id = `l-new-${store.added.size + 1}-${now}`;
  const { repeat, whenBusy, ifOffline, dropAfterMinutes, durationMinutes } = n.settings;
  store.added.set(id, {
    id,
    domain: n.domain,
    parentId: `loops-${n.domain}`,
    title: n.title,
    assignee: n.wolf,
    scheduledFor: new Date(now + 3_600_000).toISOString(),
    durationMinutes,
    loop: { repeat, whenBusy, ifOffline, enabled: true, ...(dropAfterMinutes !== undefined ? { dropAfterMinutes } : {}) },
    runs7d: { ok: 0, failed: 0, skipped: 0 },
  });
  store.prompts.set(id, n.prompt);
  return id;
}
