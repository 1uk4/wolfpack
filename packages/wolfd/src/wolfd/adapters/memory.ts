/** The `@wolfpack/memory`-backed MemoryPort; `memory()` returns it. */
import {
  createPromotedLedger,
  fetchWorkItem,
  shareWorkReads,
  fetchWorkSources,
  isTopicId,
  isWorkId,
  memoryState,
  pooledKeys,
  readBound,
  readMemoryNode,
  readMemoryObservations,
  readMemoryStatus,
  readMemoryTopic,
  readMemoryTree,
  readSessionTopics,
  readWorkList,
  readWorkRecord,
  setTopicKeepLocal,
} from "@wolfpack/memory";
import * as mem from "@wolfpack/memory";
import * as cons from "@wolfpack/memory/consolidation";
import type { MemoryPort } from "../ports/memory.js";

const memoryAdapter: MemoryPort = {
  ...mem,
  ...cons,
  isTopicId,
  isWorkId,
  memoryState,
  pooledKeys,
  readMemoryStatus,
  readMemoryObservations,
  readMemoryTopic,
  readSessionTopics,
  setTopicKeepLocal,
  readMemoryTree,
  readMemoryNode,
  fetchWorkItem,
  shareWorkReads,
  fetchWorkSources,
  readBound,
  readWorkList,
  readWorkRecord,
  createPromotedLedger,
};

export function memory(): MemoryPort {
  return memoryAdapter;
}
