"use client";
// The lookup behind a work-id chip card, through the SDK (`GET /v1/work/:id`). Shared so any system can show chips without importing the Work system.
import { useCallback, useRef } from "react";
import type { LoadWorkFacts, WorkFacts } from "../ui/work-id-chip";
import { useRuntime } from "./app";

const TTL_MS = 60_000;

/** One lookup per id per minute (a chip opened twice asks once); a 404 is kept for the session, a failure is never kept. */
export function useWorkFacts(): LoadWorkFacts {
  const api = useRuntime().client.api;
  const cache = useRef(new Map<string, { at: number; facts: WorkFacts | null }>());
  return useCallback(
    async (id: string) => {
      const hit = cache.current.get(id);
      if (hit && (hit.facts === null || Date.now() - hit.at < TTL_MS)) return hit.facts;
      try {
        const { item } = await api.work.get({ path: { id } });
        const facts: WorkFacts = { title: item.title, kind: item.kind, stage: item.stage, workspace: item.domain, assignee: item.assignee };
        cache.current.set(id, { at: Date.now(), facts });
        return facts;
      } catch (e) {
        if ((e as { code?: string } | null)?.code === "not_found") {
          cache.current.set(id, { at: Date.now(), facts: null });
          return null;
        }
        throw e;
      }
    },
    [api],
  );
}
