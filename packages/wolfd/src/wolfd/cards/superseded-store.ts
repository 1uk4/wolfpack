/** Answered pages of paged cards an owner message superseded, kept on disk so a restart still shows them: `<den>/superseded/<threadId>.json`. */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { SettledProgress } from "./thread-cards.js";

const fileOf = (den: string, threadId: string) => join(den, "superseded", `${encodeURIComponent(threadId)}.json`);

export function loadSuperseded(den: string, threadId: string): Map<string, SettledProgress> {
  try {
    const v = JSON.parse(readFileSync(fileOf(den, threadId), "utf8")) as Record<string, SettledProgress>;
    return new Map(Object.entries(v).filter(([, p]) => p && typeof p.pagesDone === "number"));
  } catch {
    return new Map();
  }
}

/** Write the whole map (temp file then rename); an empty map removes the file. */
export function saveSuperseded(den: string, threadId: string, items: ReadonlyMap<string, SettledProgress>): void {
  const f = fileOf(den, threadId);
  if (items.size === 0) {
    rmSync(f, { force: true });
    return;
  }
  mkdirSync(dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(Object.fromEntries(items)));
  renameSync(tmp, f);
}

export const removeSuperseded = (den: string, threadId: string) => rmSync(fileOf(den, threadId), { force: true });
