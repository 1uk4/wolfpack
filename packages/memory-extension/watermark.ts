import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { ConversationMessage } from "@wolfpack/engine/extension";

// ─── Watermarks ────────────────────────────────────────────────────────────

/**
 * Per-conversation observer position, `<den>/.memory/watermarks/<conversationId>.json`.
 *
 * `lastEntryId` is the newest committed entry already observed, advanced after each pooled chunk. afterResponse fires
 * before the response it reports is committed, so the observer may read that response from the hook itself; `tail`
 * fingerprints it and `tailAfter` is the entry position it was observed at. Its committed twin is the first entry after
 * `tailAfter`; when it shows up it is skipped instead of observed twice.
 */
export interface Watermark {
  lastEntryId: number;
  tail?: string;
  tailAfter?: number;
}

const watermarkFile = (den: string, conversationId: number) => join(den, ".memory", "watermarks", `${conversationId}.json`);

/** `undefined` when this conversation has never been observed (no file). */
export async function readWatermark(den: string, conversationId: number): Promise<Watermark | undefined> {
  try {
    const w = JSON.parse(await readFile(watermarkFile(den, conversationId), "utf-8")) as Watermark;
    if (typeof w.lastEntryId === "number") return w;
  } catch {
    /* none yet */
  }
  return undefined;
}

/**
 * Start from now: with no watermark, everything before the current turn's first user message is skipped (no backfill
 * of history from before the observer ran). A brand-new conversation's only user message is its first, so it is
 * captured whole; a fork's own entries start at the fork point.
 */
export function seedWatermark(committed: ConversationMessage[]): Watermark {
  for (let i = committed.length - 1; i >= 0; i--) {
    if (committed[i].message.role === "user") return { lastEntryId: committed[i].entryId - 1 };
  }
  // No user message among the conversation's own entries (a fork continuing mid-turn): they are all new.
  return { lastEntryId: 0 };
}

/** Chunk id -> the entry watermark it covers. A `:current` chunk (the hook's uncommitted copy) covers its prefix. */
export const chunkEntryId = (id: string): number => Number(id.split(":")[0]);

export async function writeWatermark(den: string, conversationId: number, w: Watermark): Promise<void> {
  const file = watermarkFile(den, conversationId);
  await mkdir(join(den, ".memory", "watermarks"), { recursive: true });
  await writeFile(`${file}.tmp`, JSON.stringify(w));
  await rename(`${file}.tmp`, file);
}
