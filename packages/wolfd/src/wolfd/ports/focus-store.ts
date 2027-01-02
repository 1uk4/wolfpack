/**
 * A wolf's thread focus records, as wolfd services see them. Services import this interface only;
 * `adapters/focus-store.ts` builds it over memory's focus files (the on-disk format is memory's). Types only.
 * A store built without a den answers null and does nothing, so callers need no den guard.
 */
import type { Focus } from "@wolfpack/memory";

export type { Focus };

export interface FocusStore {
  /** The thread's focus, or null when it focuses nothing. */
  get(threadId: string): Focus | null;
  /** Write the thread's focus, or clear it with null. */
  set(threadId: string, focus: Focus | null): void;
  list(): Map<string, Focus>;
  /** The focus of the thread bound to this conversation id, or null. */
  ofConversation(conversationId: number): Focus | null;
  /** Focus a feature thread on its feature (workspace = the feature's domain, itemId = featureId). */
  bindFeature(threadId: string, b: { workId: string; domain: string }): void;
  /** Clear a thread's focus (a rollback). */
  unbind(threadId: string): void;
  /** Clear the focus of every thread on a finished item and leave each an ended notice; returns the threads cleared. */
  complete(done: { workIds: Iterable<string>; viaFeature?: boolean; title: string; id: string; exceptThread?: string }): string[];
  /** A feature graduated: clear every thread focusing it or one of its archived tasks. */
  graduated(g: { id: string; title: string; archived: string[]; exceptThread?: string }): string[];
}
