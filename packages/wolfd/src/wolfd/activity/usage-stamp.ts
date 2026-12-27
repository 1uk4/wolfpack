/**
 * wolfd's side of turn-boundary stamping (ADR 0018): at each turn end, snapshot which machine, workspace, work
 * item and thread the conversation had; the usage ingest applies the snapshot to the rows it appends later.
 * The conversation -> thread map (usage's thread-map.ts, ADR 0039) is kept in step with the saved threads, so old
 * `conv-<id>` rows resolve to their thread at read time.
 */
import { createFocusStore } from "../adapters/focus-store.js";
import { join } from "node:path";
import { usage } from "../adapters/usage.js";
import type { StampRegistry } from "../ports/usage.js";
import { loadThreads } from "../threads/threads.js";

export interface WolfStamper {
  registry: StampRegistry;
  /** A turn finished on conversation `cid`. */
  turnEnd(cid: string): void;
  /** Rewrite the conversation -> thread map from home and the saved threads (conversations of removed threads drop out). */
  syncThreads(): void;
  /** A subagent conversation was spawned for `item` (the parent's work item, when it has one). */
  childStarted(cid: string, item: string | undefined, cwd: string): void;
}

export function createWolfStamper(o: {
  den: string;
  workspace: string;
  /** The wolf name and its home conversation id: the home thread is `<wolf>/home`. */
  home?: { wolf: string; cid: string };
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  file?: string;
}): WolfStamper {
  const registry = usage().createStampRegistry({ file: o.file ?? join(o.den, "factory", "usage-stamps.json") });
  const focus = createFocusStore(o.den);
  const map = usage().createConvThreadMap({ file: usage().convThreadsFile(o.den) });
  const homeId = o.home ? `${o.home.wolf}/home` : undefined;
  const machine = (): string => usage().machineId(o.env ?? process.env);
  const now = o.now ?? (() => new Date());
  return {
    registry,
    turnEnd(cid) {
      try {
        const item = focus.ofConversation(Number(cid))?.itemId;
        const saved = loadThreads(o.den).find((t) => t.conversationId === cid);
        const workspace = saved?.workspace?.path ?? o.workspace;
        const thread = o.home && cid === o.home.cid ? homeId : saved?.id;
        if (thread) map.record(cid, thread);
        registry.snapshot({
          session: `conv-${cid}`,
          machine: machine(),
          workspace,
          ...(item ? { item } : {}),
          ...(thread ? { thread } : {}),
          at: now().toISOString(),
        });
      } catch {
        /* stamping must never fail a turn */
      }
    },
    syncThreads() {
      try {
        const pairs = loadThreads(o.den).map((t) => ({ cid: t.conversationId, threadId: t.id }));
        map.replaceAll([...(o.home && homeId ? [{ cid: o.home.cid, threadId: homeId }] : []), ...pairs]);
      } catch {
        /* the map must never fail startup */
      }
    },
    childStarted(cid, item, cwd) {
      registry.pin({ session: `conv-${cid}`, machine: machine(), workspace: cwd, ...(item ? { item } : {}) });
    },
  };
}
