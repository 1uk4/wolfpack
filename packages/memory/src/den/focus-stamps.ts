/**
 * Focus stamps (F9c task 2): the focus a message carried when it was written. An observation records the focus
 * stamped on its source messages, never the thread's focus at observe time (the user may have switched since).
 *
 *   <den>/.memory/stamps/<url-encoded thread id>.jsonl   one line per entry: {entryId, focus, at}
 *
 * First write per entryId wins, so replays (a re-run observer, a restarted hook) never overwrite. `entryId` is any
 * string the caller keeps unique within the thread (the memory extension uses `<conversationId>:<entry id>`).
 */
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Focus } from "./focus-file.js";

/** A focus without `since`: where the message was filed from. */
export type StampedFocus = Omit<Focus, "since">;

const fileOf = (den: string, threadId: string) => join(den, ".memory", "stamps", `${encodeURIComponent(threadId)}.jsonl`);

const slim = (f: Focus | StampedFocus): StampedFocus => ({
  workspace: f.workspace,
  ...(f.itemId ? { itemId: f.itemId } : {}),
  ...(f.featureId ? { featureId: f.featureId } : {}),
});

/** entryId -> focus (null: the thread focused nothing). Later duplicate lines are ignored; bad lines are skipped. */
export function readStamps(den: string, threadId: string): Map<string, StampedFocus | null> {
  const out = new Map<string, StampedFocus | null>();
  let text: string;
  try {
    text = readFileSync(fileOf(den, threadId), "utf-8");
  } catch {
    return out;
  }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line) as { entryId?: unknown; focus?: StampedFocus | null };
      if (typeof v.entryId !== "string" || out.has(v.entryId)) continue;
      out.set(v.entryId, v.focus && typeof v.focus.workspace === "string" ? slim(v.focus) : null);
    } catch {
      /* torn line */
    }
  }
  return out;
}

/** Stamp `entryId` with `focus`; a no-op when it is already stamped. */
export function stampMessage(den: string, threadId: string, entryId: string, focus: Focus | StampedFocus | null): void {
  if (readStamps(den, threadId).has(entryId)) return;
  mkdirSync(join(den, ".memory", "stamps"), { recursive: true });
  appendFileSync(fileOf(den, threadId), JSON.stringify({ entryId, focus: focus ? slim(focus) : null, at: new Date().toISOString() }) + "\n");
}
