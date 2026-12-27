/** Where the sub-agent records live. The manager persists the whole set in one write (state and outbox together). */
import type { ChildRecord } from "./subagent-store.js";

export interface ChildStore {
  /** The saved children. Bad records are skipped and reported through `onError`. */
  load(onError?: (e: unknown) => void): ChildRecord[];
  /** Replace the saved set atomically. Throws on a write failure. */
  save(all: readonly ChildRecord[]): void;
}
