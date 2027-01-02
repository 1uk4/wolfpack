/**
 * The one writer of thread focus. Everything that focuses, unfocuses or completes a thread's focus goes through a
 * FocusStore built over a den; the raw write functions in focus-file.ts are not exported from the package
 * (the lint rule wp/reserved-text rejects any other source that names them). A store built without a den answers
 * null and does nothing, so callers need no den guard. The on-disk format is focus-file.ts's.
 */
import { listFocused, readFocus, readFocusOfConversation, unfocusCompleted, unfocusOnGraduation, writeFocus, writeFocusOfConversation, type Focus } from "./focus-file.js";

export interface FocusStore {
  /** The thread's focus, or null when it focuses nothing. */
  get(threadId: string): Focus | null;
  /** Write the thread's focus, or clear it with null. */
  set(threadId: string, focus: Focus | null): void;
  list(): Map<string, Focus>;
  /** The focus of the thread bound to this conversation id, or null. */
  ofConversation(conversationId: number): Focus | null;
  /** Write (or clear with null) the focus of the thread bound to this conversation id. */
  setForConversation(conversationId: number, focus: Focus | null): void;
  /** Focus a feature thread on its feature (workspace = the feature's domain, itemId = featureId). */
  bindFeature(threadId: string, b: { workId: string; domain: string }): void;
  /** Clear a thread's focus (a rollback). */
  unbind(threadId: string): void;
  /** Clear the focus of every thread on a finished item and leave each an ended notice; returns the threads cleared. */
  complete(done: { workIds: Iterable<string>; viaFeature?: boolean; title: string; id: string; exceptThread?: string }): string[];
  /** A feature graduated: clear every thread focusing it or one of its archived tasks; returns the threads cleared. */
  graduated(g: { id: string; title: string; archived: string[]; exceptThread?: string }): string[];
}

export function createFocusStore(den?: string): FocusStore {
  if (!den) {
    return {
      get: () => null,
      list: () => new Map(),
      set: () => undefined,
      ofConversation: () => null,
      setForConversation: () => undefined,
      bindFeature: () => undefined,
      unbind: () => undefined,
      complete: () => [],
      graduated: () => [],
    };
  }
  return {
    get: (threadId) => readFocus(den, threadId),
    list: () => new Map(listFocused(den).map((f) => [f.threadId, f.focus])),
    set: (threadId, focus) => writeFocus(den, threadId, focus),
    ofConversation: (cid) => readFocusOfConversation(den, cid),
    setForConversation: (cid, focus) => writeFocusOfConversation(den, cid, focus),
    bindFeature: (threadId, b) => writeFocus(den, threadId, { workspace: b.domain, itemId: b.workId, featureId: b.workId, since: new Date().toISOString() }),
    unbind: (threadId) => writeFocus(den, threadId, null),
    complete: (done) => unfocusCompleted(den, done),
    graduated: (g) => unfocusOnGraduation(den, g),
  };
}
