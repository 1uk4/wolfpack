/** The memory-backed FocusStore over one den; with no den every read is null and every write a no-op. */
import { readFocus, readFocusOfConversation, unfocusCompleted, writeFocus } from "@wolfpack/memory";
import type { Focus, FocusStore } from "../ports/focus-store.js";

export function createFocusStore(den: string | undefined): FocusStore {
  if (!den) return { get: () => null, set: () => undefined, ofConversation: () => null, bindFeature: () => undefined, unbind: () => undefined, complete: () => [] };
  return {
    get: (threadId) => readFocus(den, threadId),
    set: (threadId, focus: Focus | null) => writeFocus(den, threadId, focus),
    ofConversation: (cid) => readFocusOfConversation(den, cid),
    bindFeature: (threadId, b) => writeFocus(den, threadId, { workspace: b.domain, itemId: b.workId, featureId: b.workId, since: new Date().toISOString() }),
    unbind: (threadId) => writeFocus(den, threadId, null),
    complete: (done) => unfocusCompleted(den, done),
  };
}
