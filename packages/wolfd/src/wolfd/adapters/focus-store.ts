/** The memory-backed FocusStore over one den (memory owns the implementation; with no den every read is null and every write a no-op). */
import { createFocusStore as createMemoryFocusStore } from "@wolfpack/memory";
import type { FocusStore } from "../ports/focus-store.js";

export function createFocusStore(den: string | undefined): FocusStore {
  return createMemoryFocusStore(den);
}
