/**
 * A thread's waiting messages, kept on disk so a restart does not lose them: the held non-owner ones in `<den>/held/<threadId>.json`, and
 * the inputs the engine has queued but not started (so an abort can still send them again) in `<den>/queued/<threadId>.json`.
 * Queued card answers stay in memory only.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AttachmentRef } from "@wolfpack/protocol";
import type { ReadyAnswer } from "../../cards/cards.js";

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
  writePrivate(f, `${f}.${process.pid}.tmp`, items);
}
/** Temp file then rename, readable by its owner only: a leftover temp file would keep its own mode. */
function writePrivate(file: string, tmp: string, items: unknown): void {
  rmSync(tmp, { force: true });
  writeFileSync(tmp, JSON.stringify(items), { mode: 0o600 });
  renameSync(tmp, file);
}
/** Delete a thread's held file: only for a thread that will never load again (removed or discarded), never on close. */
export const removeHeld = (den: string, threadId: string) => rmSync(fileOf(den, threadId), { force: true });

/** A submission the engine accepted as queued: a chat message (text, refs) or a card answer (cardAnswers). */
export interface QueuedOwner {
  text: string;
  /** The owner's own words in `text`: /<skill> is judged on them again when it is re-sent. */
  typed?: readonly string[];
  refs: readonly AttachmentRef[];
  /** Who sent it: a re-send keeps it. Unset for card answers. */
  origin?: "owner" | HeldOrigin;
  cardAnswers?: ReadyAnswer[];
  /** Withdrawn by an abort and not sent again yet: kept on file so a restart still sends it. */
  withdrawn?: boolean;
  /** The key it is kept on file under while `withdrawn`. */
  fileId?: number;
  /** The engine id the owner (and the console row) knows this message by; kept across an abort's resubmission. */
  origId?: number;
}

const queuedFileOf = (den: string, threadId: string) => join(den, "queued", `${encodeURIComponent(threadId)}.json`);

/** Submission id -> what was sent; every change is written through. A missing or corrupt file loads as empty. */
export class QueuedInputs extends Map<number, QueuedOwner> {
  constructor(
    private readonly den: string | undefined,
    private readonly threadId: string,
  ) {
    super();
  }

  load(): void {
    if (!this.den) return;
    try {
      const v: unknown = JSON.parse(readFileSync(queuedFileOf(this.den, this.threadId), "utf8"));
      for (const e of Array.isArray(v) ? v : [])
        if (typeof e?.id === "number" && typeof e.text === "string" && Array.isArray(e.refs)) {
          // `wolf: true` is the earlier shape of an agent's message.
          const origin = e.origin === "agent" || e.origin === "system" ? e.origin : e.wolf === true ? "agent" : undefined;
          super.set(e.id, {
            text: e.text,
            refs: e.refs,
            ...(Array.isArray(e.typed) ? { typed: e.typed } : {}),
            origId: typeof e.origId === "number" ? e.origId : e.id,
            ...(origin ? { origin } : {}),
            ...(e.withdrawn === true ? { withdrawn: true } : {}),
          });
        }
    } catch {
      /* none, or unreadable */
    }
  }

  override set(id: number, item: QueuedOwner): this {
    super.set(id, item);
    this.save();
    return this;
  }

  override delete(id: number): boolean {
    const had = super.delete(id);
    if (had) this.save();
    return had;
  }

  private save(): void {
    if (!this.den) return;
    const file = queuedFileOf(this.den, this.threadId);
    // A failed write costs only the restart case: the live queue still works.
    try {
      const items = [...this]
        .filter(([, i]) => !i.cardAnswers)
        .map(([id, i]) => ({ id, text: i.text, typed: i.typed, refs: i.refs, origin: i.origin, origId: i.origId, withdrawn: i.withdrawn }));
      if (items.length === 0) rmSync(file, { force: true });
      else {
        mkdirSync(dirname(file), { recursive: true });
        writePrivate(file, `${file}.tmp`, items);
      }
    } catch (e) {
      console.warn(`[thread ${this.threadId}] could not save the queued inputs: ${e instanceof Error ? e.message : e}`);
    }
  }
}

export const removeQueued = (den: string, threadId: string) => rmSync(queuedFileOf(den, threadId), { force: true });
