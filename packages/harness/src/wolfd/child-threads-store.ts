/** The sub-agent records as thread rows in child-threads.json (stub: the red tests come first). */
import { join } from "node:path";
import type { ChildStore } from "./child-store.js";

export const childThreadsFile = (den: string) => join(den, "wolfd", "child-threads.json");

export function childThreadStore(_den: string): ChildStore {
  return { load: () => [], save: () => undefined };
}
