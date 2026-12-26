/** The held non-owner messages of one thread, kept on disk so a restart does not lose them: `<den>/held/<threadId>.json`. */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AttachmentRef } from "@wolfpack/protocol";

export type HeldOrigin = "agent" | "system";
export interface HeldMessage {
  id: string;
  text: string;
  whenBusy: "steer" | "followUp" | "reject";
  refs: readonly AttachmentRef[];
  origin: HeldOrigin;
  internal?: boolean;
  viaManager?: boolean;
  /** The owner's own words inside a waiting child's held message (SubmitOpts.typed). */
  typed?: readonly string[];
}

const fileOf = (den: string, threadId: string) => join(den, "held", `${encodeURIComponent(threadId)}.json`);

export function loadHeld(den: string, threadId: string): HeldMessage[] {
  try {
    const v = JSON.parse(readFileSync(fileOf(den, threadId), "utf8"));
    const ok = (h: HeldMessage) =>
      h &&
      typeof h.text === "string" &&
      typeof h.id === "string" &&
      (h.origin === "agent" || h.origin === "system") &&
      (h.whenBusy === "steer" || h.whenBusy === "followUp" || h.whenBusy === "reject");
    return Array.isArray(v)
      ? v.filter(ok).map((h) => ({ ...h, refs: Array.isArray(h.refs) ? h.refs : [], typed: Array.isArray(h.typed) ? h.typed : undefined }))
      : [];
  } catch {
    return [];
  }
}

/** Write the whole queue (temp file then rename); an empty queue removes the file. */
export function saveHeld(den: string, threadId: string, items: readonly HeldMessage[]): void {
  const f = fileOf(den, threadId);
  if (items.length === 0) {
    rmSync(f, { force: true });
    return;
  }
  mkdirSync(dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(items));
  renameSync(tmp, f);
}
/** Delete a thread's held file: only for a thread that will never load again (removed or discarded), never on close. */
export const removeHeld = (den: string, threadId: string) => rmSync(fileOf(den, threadId), { force: true });
