import { DEFAULT_THREAD_SETTINGS, type ThreadSettings } from "@wolfpack/protocol";
import type { ThreadHost } from "../threads/thread-host.js";
import type { ThreadRuntime } from "../threads/thread.js";
import { recordOwnerReply } from "../threads/threads.js";

export function openRunChat(t: ThreadRuntime, host: ThreadHost, conversationId: number): () => void {
  const before = t.settings;
  const record = (at: string | undefined, settings: ThreadSettings) => {
    if (host.den) recordOwnerReply(host.den, t.summary.id, conversationId, at, settings, (e) => host.onError(e));
    t.ownerRepliedAt = at;
    t.settings = settings;
    host.emitWolf({ type: "thread-updated", thread: t.threadSummary() });
  };
  record(new Date().toISOString(), before.autonomy === "hands-off" ? { ...before, autonomy: DEFAULT_THREAD_SETTINGS.autonomy } : before);
  return () => record(undefined, before);
}
