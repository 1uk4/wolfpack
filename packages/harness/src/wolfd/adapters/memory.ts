/** The `@wolfpack/memory`-backed MemoryPort; `memory()` is a module-level seam like `hub()` (see adapters/hub.ts). */
import {
  createPromotedLedger, fetchWorkItem, fetchWorkSources, isTopicId, isWorkId, memoryState, pooledKeys, readBound, readMemoryNode,
  readMemoryObservations, readMemoryStatus, readMemoryTopic, readMemoryTree, readSessionTopics, readWorkList, readWorkRecord, setTopicKeepLocal,
} from "@wolfpack/memory";
import type { MemoryPort } from "../ports/memory.js";

export const memoryAdapter: MemoryPort = {
  isTopicId, isWorkId, memoryState, pooledKeys, readMemoryStatus, readMemoryObservations, readMemoryTopic, readSessionTopics, setTopicKeepLocal,
  readMemoryTree, readMemoryNode, fetchWorkItem, fetchWorkSources, readBound, readWorkList, readWorkRecord, createPromotedLedger,
};

let bound: MemoryPort | undefined;
export function memory(): MemoryPort { return bound ?? memoryAdapter; }
export function bindMemory(port: MemoryPort): void { bound = port; }
export function resetMemory(): void { bound = undefined; }
