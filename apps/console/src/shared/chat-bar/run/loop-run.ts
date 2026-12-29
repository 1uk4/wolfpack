"use client";
import type { AnyThreadSummary } from "@wolfpack/protocol";
import { queries } from "../../query/frame-service";
import { useServiceQuery } from "../../query/hooks";
import { useRuntime } from "../../app/app";
import { isLoopRunId } from "../../thread/loop-run";

export interface LoopRunLookup {
  thread: AnyThreadSummary | undefined;
  gone: boolean;
}

export function useLoopRun(threadId: string | null | undefined): LoopRunLookup {
  const api = useRuntime().client.api;
  const q = useServiceQuery(threadId && isLoopRunId(threadId) ? queries.loopThread(api, threadId) : null);
  return { thread: q.data ?? undefined, gone: q.data === null };
}

export function useLoopRunStart(workId: string | undefined, threadId: string): string | undefined {
  const api = useRuntime().client.api;
  const q = useServiceQuery(workId ? queries.loopRunStart(api, workId, threadId) : null);
  return q.data ?? undefined;
}
