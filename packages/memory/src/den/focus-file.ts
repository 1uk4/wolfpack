/**
 * Thread focus (F13 task 4, ADR 0036): the one record of what a thread works on. It replaces the per-conversation
 * binding file (`<den>/factory/conversations/<cid>/active-task.json`) and the holder lookup.
 *
 *   <den>/wolfd/focus/<url-encoded thread id>.json  { focus?, ended?, closed? }
 *
 * `focus` is `{workspace, itemId?, featureId?, since}`; no file, or no `focus`, means the thread focuses nothing.
 * Focus excludes nobody: any number of threads may focus one item (exclusivity is `PUT /v1/work/:id/hold`).
 * `ended` is the once-only "your item is complete" notice; `closed` is left on a feature thread whose feature graduated.
 * One small file per thread, written by temp file + rename, so a reader sees the old or the new state, never half.
 * Read-modify-write assumes ONE writer process per den (wolfd and the memory extension in its process); two processes writing
 * the same thread file at once could lose one update.
 * Pure file access: deciding WHICH thread an engine conversation belongs to is `threadOfConversation` (the
 * conversation -> thread map wolfd keeps, ADR 0039); which conversation may write stays in the memory extension.
 */
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface Focus {
  /** The workspace (the item's domain). */
  workspace: string;
  itemId?: string;
  /** The item's parent feature at focus time, when it has a real one (where the item's Record lives). */
  featureId?: string;
  since: string;
}

/** Left on a thread whose focused item completed; the next prompt says it once. */
export interface EndedNotice {
  workId: string;
  title: string;
  at: string;
}
export interface ClosedMarker {
  workId: string;
  title: string;
  at: string;
}

interface Stored {
  focus?: Focus;
  ended?: EndedNotice;
  closed?: ClosedMarker;
}

const dirOf = (den: string) => join(den, "wolfd", "focus");
const fileOf = (den: string, threadId: string) => join(dirOf(den), `${encodeURIComponent(threadId)}.json`);

function read(den: string, threadId: string): Stored {
  try {
    const v = JSON.parse(readFileSync(fileOf(den, threadId), "utf-8")) as Stored | null;
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

function write(den: string, threadId: string, s: Stored): void {
  const file = fileOf(den, threadId);
  mkdirSync(dirOf(den), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(s, null, 2));
    renameSync(tmp, file);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      /* already gone */
    }
    throw err;
  }
}

export function readFocus(den: string, threadId: string): Focus | null {
  const f = read(den, threadId).focus;
  return f && typeof f.workspace === "string" ? f : null;
}

/** Set the thread's focus, or clear it with null. Focusing again drops a pending "item complete" notice. */
export function writeFocus(den: string, threadId: string, focus: Focus | null): void {
  const s = read(den, threadId);
  if (focus) {
    const { ended: _ended, ...rest } = s;
    write(den, threadId, { ...rest, focus });
  } else {
    const { focus: _focus, ...rest } = s;
    write(den, threadId, rest);
  }
}

/** Every thread with a focus. */
export function listFocused(den: string): Array<{ threadId: string; focus: Focus }> {
  let names: string[] = [];
  try {
    names = readdirSync(dirOf(den));
  } catch {
    return [];
  }
  const out: Array<{ threadId: string; focus: Focus }> = [];
  for (const n of names) {
    if (!n.endsWith(".json")) continue;
    let threadId: string;
    try {
      threadId = decodeURIComponent(n.slice(0, -".json".length));
    } catch {
      continue;
    } // a stray file name: skip it
    const focus = readFocus(den, threadId);
    if (focus) out.push({ threadId, focus });
  }
  return out;
}

// --- engine conversation -> thread (the map wolfd keeps for usage rows too, ADR 0039) ---

const convThreadsFile = (den: string) => join(den, "factory", "conv-threads.json");

/** The thread of engine conversation `cid`. Before wolfd records the pair it is `conv-<cid>`, so nothing is lost or shared. */
export function threadOfConversation(den: string, cid: number | string): string {
  try {
    const m = JSON.parse(readFileSync(convThreadsFile(den), "utf-8")) as Record<string, unknown>;
    const t = m[`conv-${cid}`];
    if (typeof t === "string" && t) return t;
  } catch {
    /* none yet */
  }
  return `conv-${cid}`;
}

export const readFocusOfConversation = (den: string, cid: number): Focus | null => readFocus(den, threadOfConversation(den, cid));
export const writeFocusOfConversation = (den: string, cid: number, focus: Focus | null): void => writeFocus(den, threadOfConversation(den, cid), focus);

// --- "your item is complete" notice, once ---

export function writeEndedNotice(den: string, threadId: string, n: EndedNotice): void {
  write(den, threadId, { ...read(den, threadId), ended: n });
}

export function peekEndedNotice(den: string, threadId: string): EndedNotice | null {
  const n = read(den, threadId).ended;
  return n?.workId ? n : null;
}

export function clearEndedNotice(den: string, threadId: string): void {
  const s = read(den, threadId);
  if (!s.ended) return;
  const { ended: _drop, ...rest } = s;
  write(den, threadId, rest);
}

/** Read and remove the notice: it is shown once. */
export function takeEndedNotice(den: string, threadId: string): EndedNotice | null {
  const n = peekEndedNotice(den, threadId);
  if (n) clearEndedNotice(den, threadId);
  return n;
}

/** Left on a feature thread whose feature graduated (persistent; wolfd reads it to close the thread). */
export function readFeatureClosed(den: string, threadId: string): ClosedMarker | null {
  const c = read(den, threadId).closed;
  return c?.workId ? c : null;
}

/** A feature graduated: clear every thread focusing it or one of its archived tasks (the caller included unless excepted). */
export function unfocusOnGraduation(den: string, g: { id: string; title: string; archived: string[]; exceptThread?: string }): string[] {
  return unfocusCompleted(den, {
    workIds: g.archived,
    viaFeature: true,
    title: g.title,
    id: g.id,
    ...(g.exceptThread ? { exceptThread: g.exceptThread } : {}),
  });
}

/**
 * Clear the focus of every thread on a finished item (`workIds` against itemId, and with `viaFeature` against its
 * featureId too), except `exceptThread`, and leave each a notice. Returns the threads cleared.
 */
export function unfocusCompleted(
  den: string,
  done: { workIds: Iterable<string>; viaFeature?: boolean; title: string; id: string; exceptThread?: string },
): string[] {
  const ids = new Set(done.workIds);
  const out: string[] = [];
  for (const { threadId, focus } of listFocused(den)) {
    if (threadId === done.exceptThread) continue;
    const hit = (focus.itemId && ids.has(focus.itemId)) || (done.viaFeature && focus.featureId && ids.has(focus.featureId));
    if (!hit) continue;
    const at = new Date().toISOString();
    const { focus: _f, ...rest } = read(den, threadId);
    write(den, threadId, {
      ...rest,
      ended: { workId: done.id, title: done.title, at },
      ...(done.viaFeature && focus.itemId === done.id ? { closed: { workId: done.id, title: done.title, at } } : {}),
    });
    out.push(threadId);
  }
  return out;
}
