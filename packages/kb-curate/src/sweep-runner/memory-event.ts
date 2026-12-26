import type { MemoryEvent } from "@wolfpack/protocol";
import { scanSecrets } from "@wolfpack/kb-core";

/** A MemoryEvent before the host stamps wolf and timestamp: what the sweep hands to its injected `emit`. */
export type MemoryEventDraft = MemoryEvent extends infer E ? (E extends unknown ? Omit<E, "wolf" | "timestamp"> : never) : never;

/** One line, secrets redacted, capped: the only free text a MemoryEvent may carry. */
export function oneLine(text: string, max = 120): string {
  const first = text.split("\n").find((l) => l.trim() !== "") ?? "";
  const line = scanSecrets(first).text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
