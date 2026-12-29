/**
 * Feature threads on disk: the thread registry (`<den>/wolfd/threads.json`, so wolfd re-attaches them after a restart)
 * and the focus of a feature thread (its feature), written here because the thread is created by the server, not by a model's task_bind.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_THREAD_SETTINGS,
  resolveThreadSettings,
  shipsWithoutCard,
  ThreadAutonomySchema,
  autonomyOfLegacyAutoShip,
  ThreadModelRefSchema,
  ThreadSettingsSchema,
  ThreadColorSchema,
  type ThreadSettings,
} from "@wolfpack/protocol";
import type { Workspace } from "@wolfpack/workspaces";
import { memory } from "../adapters/memory.js";
import { removeHeld, removeQueued } from "./queue/held-store.js";
import { removeSuperseded } from "../cards/superseded-store.js";
import { HttpError } from "../http-error.js";

export type ThreadModelRef = { provider: string; id: string };

export interface SavedThread {
  id: string;
  conversationId: string;
  kind: "feature" | "loop";
  workItemId: string;
  /** Loop threads: the run this thread serves (one thread per run). */
  runId?: string;
  /** Loop threads: when the run thread was created (ISO); retention keeps the newest. */
  createdAt?: string;
  title: string;
  /** The thread that handed this one off (home), recorded on the first handoff. */
  openerThreadId?: string;
  /** Set once the feature graduated: the thread is read-only history. */
  closedReason?: string;
  ownerRepliedAt?: string;
  /** Set once the owner archived the thread: hidden from the default list, transcript kept. */
  archived?: boolean;
  /** The feature branch's worktree, set on the first worktree spawn; the thread's cwd lives there from then on. */
  workspace?: Workspace;
  /** Header git tree: the branch the feature branch was cut from, recorded when the workspace was created. */
  workspaceBase?: string;
  /** The `branch-base:` ref the feature branch was cut from (origin/<ref>); absent when it was cut from the home branch. */
  baseRef?: string;
  /** Set once the end-of-feature turn was sent (ISO time): a second ship, a retry or a restart does not send another. */
  endOfFeatureAt?: string;
  /** Composer settings (model tier, auto-ship). Absent = the defaults (main, off). */
  tier?: ThreadSettings["tier"];
  autoShip?: boolean; // legacy boolean: read as a level when `autonomy` is absent
  autonomy?: ThreadSettings["autonomy"];
  /** false = console messages queue while busy; absent = steer (on). */
  steer?: boolean;
  /** Owner colour override (a palette key); absent = automatic. */
  color?: string;
  /** The model the thread runs on; absent = the wolf default. Stored only (turns pick it up separately). */
  model?: ThreadModelRef;
  ran?: { model?: ThreadModelRef; fallbackFrom?: ThreadModelRef };
}

/** A saved thread's settings, defaults filled in (an invalid stored tier reads as main). */
export function settingsOfSaved(t: Pick<SavedThread, "tier" | "autoShip" | "autonomy" | "steer"> & { color?: unknown }): ThreadSettings {
  const level = ThreadAutonomySchema.safeParse(t.autonomy);
  const autonomy = level.success ? level.data : autonomyOfLegacyAutoShip(t.autoShip);
  const color = ThreadColorSchema.safeParse(t.color);
  const c = color.success ? { color: color.data } : {};
  const r = ThreadSettingsSchema.safeParse({ tier: t.tier ?? DEFAULT_THREAD_SETTINGS.tier, autonomy, steer: t.steer !== false, ...c });
  return r.success ? resolveThreadSettings(r.data) : { ...DEFAULT_THREAD_SETTINGS, autonomy, steer: t.steer !== false, ...c };
}

/** The home thread has no registry entry: its settings live in `<den>/wolfd/home-settings.json`. */
const homeSettingsFile = (den: string) => join(den, "wolfd", "home-settings.json");

export function loadHomeSettings(den: string): ThreadSettings {
  try {
    const raw = JSON.parse(readFileSync(homeSettingsFile(den), "utf8")) as {
      tier?: unknown;
      autoShip?: unknown;
      autonomy?: unknown;
      steer?: unknown;
      color?: unknown;
    } | null;
    return settingsOfSaved({
      tier: raw?.tier as ThreadSettings["tier"],
      autoShip: raw?.autoShip === true,
      autonomy: raw?.autonomy as ThreadSettings["autonomy"],
      steer: raw?.steer !== false,
      color: raw?.color,
    });
  } catch {
    return { ...DEFAULT_THREAD_SETTINGS };
  }
}

export function saveHomeSettings(den: string, settings: ThreadSettings): void {
  // Keys this writer does not own (for example the classifier settings, or old keys) stay as they are.
  const { tier: _t, autoShip: _a, autonomy: _n, steer: stored, color: _c, ...others } = readHomeFile(den);
  const { steer, ...rest } = settings;
  // `autoShip` is written beside the level so an older wolfd reading this file sees the same ship behaviour.
  const keep = steer ?? (typeof stored === "boolean" ? stored : undefined); // steer not mentioned: the stored one stays
  writeHomeFile(den, { ...others, ...rest, autoShip: shipsWithoutCard(settings.autonomy), ...(keep !== undefined ? { steer: keep } : {}) });
}

function readHomeFile(den: string): Record<string, unknown> {
  try {
    const raw = JSON.parse(readFileSync(homeSettingsFile(den), "utf8")) as unknown;
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function writeHomeFile(den: string, body: Record<string, unknown>): void {
  mkdirSync(join(den, "wolfd"), { recursive: true });
  const file = homeSettingsFile(den);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(body, null, 2));
  renameSync(tmp, file);
}

/** Set or remove (null) keys of home-settings.json other than the composer settings; the rest of the file is kept. */
export function writeHomeSettingsKeys(den: string, keys: Record<string, unknown>): void {
  const body = { ...readHomeFile(den) };
  for (const [k, v] of Object.entries(keys)) {
    if (v === null) delete body[k];
    else body[k] = v;
  }
  writeHomeFile(den, body);
}

/** The model chosen for a thread, null = the wolf default (or an unreadable stored value). The home thread keeps it in home-settings.json, a feature thread on its registry entry. */
export function loadThreadModel(den: string, id: string, home: boolean): ThreadModelRef | null {
  const raw = home ? readHomeFile(den).model : loadThreads(den).find((t) => t.id === id)?.model;
  const r = ThreadModelRefSchema.safeParse(raw);
  return r.success ? r.data : null;
}

/** Store (or clear, null) a thread's model. False when a feature thread is not saved. */
export function saveThreadModel(den: string, id: string, home: boolean, model: ThreadModelRef | null, onError?: (e: unknown) => void): boolean {
  if (home) {
    writeHomeSettingsKeys(den, { model });
    return true;
  }
  const threads = loadThreads(den, onError);
  if (!threads.some((t) => t.id === id)) return false;
  writeThreads(
    den,
    threads.map((t) => {
      if (t.id !== id) return t;
      const { model: _old, ...rest } = t;
      return model ? { ...rest, model } : rest;
    }),
  );
  return true;
}

export function recordOwnerReply(
  den: string,
  id: string,
  conversationId: number,
  at: string | undefined,
  settings: ThreadSettings,
  onError?: (e: unknown) => void,
): void {
  writeThreads(
    den,
    loadThreads(den, onError).map((t) => {
      if (t.id !== id) return t;
      const { ownerRepliedAt: _old, ...rest } = t;
      return { ...rest, autonomy: settings.autonomy, autoShip: shipsWithoutCard(settings.autonomy), ...(at ? { ownerRepliedAt: at } : {}) };
    }),
  );
  if (at) {
    removeHeld(den, id);
    removeQueued(den, id);
  }
  if (Number.isInteger(conversationId)) memory().writeThreadAutonomy(den, conversationId, settings.autonomy);
}

export function touchOwnerReply(den: string, id: string, at: string, onError?: (e: unknown) => void): void {
  writeThreads(
    den,
    loadThreads(den, onError).map((t) => (t.id === id ? { ...t, ownerRepliedAt: at } : t)),
  );
}

/** Record a saved feature thread's settings (no-op when the thread is not saved). Returns whether it was saved. */
export function setThreadSettings(den: string, id: string, settings: ThreadSettings, onError?: (e: unknown) => void): boolean {
  const threads = loadThreads(den, onError);
  if (!threads.some((t) => t.id === id)) return false;
  writeThreads(
    den,
    threads.map((t) => {
      if (t.id !== id) return t;
      const { color: _old, ...rest } = t;
      return {
        ...rest,
        tier: settings.tier,
        autonomy: settings.autonomy,
        autoShip: shipsWithoutCard(settings.autonomy),
        steer: settings.steer ?? t.steer ?? true,
        ...(settings.color ? { color: settings.color } : {}),
      };
    }),
  );
  return true;
}

const registryFile = (den: string) => join(den, "wolfd", "threads.json");

export const loopThreadId = (wolf: string, workId: string, runId: string): string => `${wolf}/loop-${workId}-${runId}`;

export const featureThreadId = (wolf: string, workItemId: string): string => `${wolf}/feature-${workItemId}`;

/**
 * The saved threads. A missing file is an empty registry; one that cannot be read or parsed is moved aside to
 * `threads.json.corrupt-<ts>` (reported through `onError`) so a later save cannot overwrite what it held.
 */
export function loadThreads(den: string, onError?: (e: unknown) => void): SavedThread[] {
  const file = registryFile(den);
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    quarantine(file, e, onError);
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as { threads?: SavedThread[] };
    if (!parsed || !Array.isArray(parsed.threads)) throw new Error("threads.json has no threads array");
    return parsed.threads.filter(
      (t) =>
        t &&
        (t.kind === "feature" || t.kind === "loop") &&
        typeof t.id === "string" &&
        typeof t.conversationId === "string" &&
        typeof t.workItemId === "string",
    );
  } catch (e) {
    quarantine(file, e, onError);
    return [];
  }
}

export function quarantine(file: string, cause: unknown, onError?: (e: unknown) => void): void {
  const aside = `${file}.corrupt-${Date.now()}`;
  try {
    renameSync(file, aside);
  } catch {
    // Cannot move it: refuse to carry on and overwrite it later.
    throw new Error(`thread registry ${file} is unreadable and cannot be moved aside: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
  onError?.(new Error(`thread registry ${file} was unreadable (${cause instanceof Error ? cause.message : String(cause)}); moved to ${aside}`));
}

function writeThreads(den: string, threads: SavedThread[]): void {
  mkdirSync(join(den, "wolfd"), { recursive: true });
  const tmp = `${registryFile(den)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ threads }, null, 2));
  renameSync(tmp, registryFile(den));
}

export function saveThread(den: string, thread: SavedThread, onError?: (e: unknown) => void): void {
  writeThreads(den, [...loadThreads(den, onError).filter((t) => t.id !== thread.id), thread]);
}

/** Record (or, with undefined, drop) the feature workspace of a saved thread (no-op when the thread is not saved). */
export function setThreadWorkspace(
  den: string,
  id: string,
  workspace: Workspace | undefined,
  onError?: (e: unknown) => void,
  base?: string,
  baseRef?: string,
): void {
  const threads = loadThreads(den, onError);
  if (!threads.some((t) => t.id === id)) return;
  writeThreads(
    den,
    threads.map((t) => {
      if (t.id !== id) return t;
      const { workspace: _drop, workspaceBase: _dropBase, baseRef: _dropRef, ...rest } = t;
      return workspace ? { ...rest, workspace, ...(base ? { workspaceBase: base } : {}), ...(baseRef ? { baseRef } : {}) } : rest;
    }),
  );
}

/** Mark the end-of-feature turn as sent. Returns false when it already was (or the thread is not saved): the caller skips. */
export function claimEndOfFeature(den: string, id: string, onError?: (e: unknown) => void): boolean {
  const threads = loadThreads(den, onError);
  const cur = threads.find((t) => t.id === id);
  if (!cur || cur.endOfFeatureAt) return false;
  writeThreads(
    den,
    threads.map((t) => (t.id === id ? { ...t, endOfFeatureAt: new Date().toISOString() } : t)),
  );
  return true;
}

/** Undo claimEndOfFeature (the turn could not be sent). */
export function releaseEndOfFeature(den: string, id: string, onError?: (e: unknown) => void): void {
  writeThreads(
    den,
    loadThreads(den, onError).map((t) => {
      if (t.id !== id) return t;
      const { endOfFeatureAt: _drop, ...rest } = t;
      return rest;
    }),
  );
}

export function removeThread(den: string, id: string, onError?: (e: unknown) => void): void {
  writeThreads(
    den,
    loadThreads(den, onError).filter((t) => t.id !== id),
  );
  // The thread never loads again (deleted or discarded), so its held messages have nowhere to go. close() keeps them.
  for (const remove of [removeHeld, removeQueued]) {
    try {
      remove(den, id);
    } catch (e) {
      onError?.(e);
    }
  }
  try {
    removeSuperseded(den, id);
  } catch (e) {
    onError?.(e);
  }
}

/** Mark a saved thread archived (or not). False when the registry has no such thread. */
export function setThreadArchived(den: string, id: string, archived: boolean, onError?: (e: unknown) => void): boolean {
  const threads = loadThreads(den, onError);
  if (!threads.some((t) => t.id === id)) return false;
  writeThreads(
    den,
    threads.map((t) => {
      if (t.id !== id) return t;
      const { archived: _old, ...rest } = t;
      return archived ? { ...rest, archived: true } : rest;
    }),
  );
  return true;
}

/** The feature's title and domain: from the Work API when configured, else from the id (`work-<domain>-<hash>`). */
export async function featureInfo(workItemId: string, work: { endpoint?: string; token?: string }): Promise<{ title: string; domain: string }> {
  const r = await memory().fetchWorkItem(workItemId, work);
  const fromId = /^work-([^-]+)-/.exec(workItemId)?.[1] ?? "";
  if (r.kind === "ok") {
    // A thread is only for a feature; an item the API says is something else is refused (an unreadable or unconfigured API stays open).
    if (r.item.kind && r.item.kind !== "feature") throw new HttpError("invalid_request", `${workItemId} is a ${r.item.kind}, not a feature`);
    return { title: r.item.title || workItemId, domain: r.item.domain || fromId };
  }
  return { title: workItemId, domain: fromId };
}
