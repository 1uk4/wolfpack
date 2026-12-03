/**
 * wolfd's side of turn-boundary stamping (ADR 0007): at each turn end, snapshot which machine, workspace and
 * work item the conversation had; the usage ingest applies the snapshot to the rows it appends later.
 * `thread` is left unset until F13 gives threads an identity.
 */
import { join } from "node:path";
import { readBindingFile } from "@wolfpack/memory";
import { createStampRegistry, machineId, type StampRegistry } from "@wolfpack/usage";
import { loadThreads } from "./threads.js";

export interface WolfStamper {
  registry: StampRegistry;
  /** A turn finished on conversation `cid`. */
  turnEnd(cid: string): void;
  /** A subagent conversation was spawned for `item` (the parent's work item, when it has one). */
  childStarted(cid: string, item: string | undefined, cwd: string): void;
}

export function createWolfStamper(o: { den: string; workspace: string; env?: NodeJS.ProcessEnv; now?: () => Date; file?: string }): WolfStamper {
  const registry = createStampRegistry({ file: o.file ?? join(o.den, "factory", "usage-stamps.json") });
  const machine = (): string => machineId(o.env ?? process.env);
  const now = o.now ?? (() => new Date());
  return {
    registry,
    turnEnd(cid) {
      try {
        const item = readBindingFile(o.den, Number(cid))?.workId;
        const workspace = loadThreads(o.den).find((t) => t.conversationId === cid)?.workspace?.path ?? o.workspace;
        registry.snapshot({ session: `conv-${cid}`, machine: machine(), workspace, ...(item ? { item } : {}), at: now().toISOString() });
      } catch {
        /* stamping must never fail a turn */
      }
    },
    childStarted(cid, item, cwd) {
      registry.pin({ session: `conv-${cid}`, machine: machine(), workspace: cwd, ...(item ? { item } : {}) });
    },
  };
}
