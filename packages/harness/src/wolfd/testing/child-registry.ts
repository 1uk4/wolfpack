/** Test helper: the sub-agent records of a den, read and written through the child-threads.json backend. */
import { childThreadStore } from "../child-threads-store.js";
import type { ChildRecord } from "../subagent-store.js";

export const readChildren = (den: string): ChildRecord[] => childThreadStore(den).load();
export const writeChildren = (den: string, children: readonly ChildRecord[]): void => childThreadStore(den).save(children);
