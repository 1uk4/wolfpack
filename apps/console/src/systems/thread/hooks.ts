"use client";
// Thread's hooks: what /threads calls to get its adapter and the composer's ports.
import { useQueryClient } from "@tanstack/react-query";
import type { ThreadCost, ThreadCostSplit, ThreadGit, ThreadModel } from "@wolfpack/protocol";
import { useEffect, useMemo, useRef } from "react";
import { useRuntime } from "../../shared/app/app";
import type { PrefKey } from "../../shared/prefs/keys";
import { useServiceMutation, useServiceQuery, type MutationShape, type QueryShape } from "../../shared/query/hooks";
import type { WorkRecordResponse } from "@wolfpack/client";
import type { ThreadApi } from "./api";
import { DEMO_CALL_ID, demoRun } from "../../shared/chat-bar/ask-demo";
import { useModelCatalog } from "../../shared/query/frame-hooks";
import { createBrowserEnv } from "./model/dictation";
import { createWarmMinter } from "./model/warm-minter";
import {
  COST_SETTLE_MS,
  featureThreadQuery,
  workRecordQuery,
  costQuery,
  costSplitQuery,
  draftPortFor,
  gitQuery,
  keys,
  mintSttToken,
  mutations,
  queries,
  settingsWriterFor,
  threadApiFor,
  type BindCardTextInput,
  type SaveCardPageInput,
} from "./service";
import type { ComposerDeps } from "./views/thread-page";

/** The thread adapter (the v1 SDK). */
export function useThreadApi(): ThreadApi {
  const rt = useRuntime();
  return useMemo(() => threadApiFor(rt.client.api), [rt]);
}

type CardData = Awaited<ReturnType<ReturnType<typeof queries.card>["queryFn"]>>;
type Body<K extends keyof typeof mutations> = Parameters<ReturnType<(typeof mutations)[K]>["mutationFn"]>[0];

/** One paged ask's session on the wolf (page reached, saved answers, drafts, note), kept fresh by the thread's card events. */
export function useCard(threadId: string, cardId: string): QueryShape<CardData> {
  return useServiceQuery(queries.card(useRuntime().client.api, threadId, cardId));
}

/** Saves one page as a draft (Next / Back): `run({page, body})`. */
export function useSaveCardPage(threadId: string, cardId: string): MutationShape<SaveCardPageInput, unknown> {
  const real = useServiceMutation(mutations.savePage(useRuntime().client.api, threadId, cardId));
  return cardId === DEMO_CALL_ID ? { ...real, run: (() => demoRun(false)) as never } : real; // the dev demo card never reaches the hub
}

/** Stores the note typed beside the questionnaire (empty clears it): `run({text?, attachments?})`. */
export function useCardNote(threadId: string, cardId: string): MutationShape<Body<"note">, unknown> {
  const real = useServiceMutation(mutations.note(useRuntime().client.api, threadId, cardId));
  return cardId === DEMO_CALL_ID ? { ...real, run: (() => demoRun(false)) as never } : real; // the dev demo card never reaches the hub
}

/** Submits the card once; also refreshes the thread detail: `run({answers?, note?, stepsKey?})`. */
export function useSubmitCard(threadId: string, cardId: string): MutationShape<Body<"submit">, unknown> {
  const real = useServiceMutation(mutations.submit(useRuntime().client.api, threadId, cardId));
  return cardId === DEMO_CALL_ID ? { ...real, run: (() => demoRun(true)) as never } : real; // the dev demo card never reaches the hub
}

/** Skips the card through its own thread (a card raised by another thread): `run()`. */
export function useSkipCard(threadId: string, cardId: string): MutationShape<void, unknown> {
  const real = useServiceMutation(mutations.skip(useRuntime().client.api, threadId, cardId));
  return cardId === DEMO_CALL_ID ? { ...real, run: (() => demoRun(false)) as never } : real; // the dev demo card never reaches the hub
}

/** Holds typed text or images as one question's free-text answer: `run({qid, body})`. */
export function useBindCardText(threadId: string, cardId: string): MutationShape<BindCardTextInput, unknown> {
  const real = useServiceMutation(mutations.bindText(useRuntime().client.api, threadId, cardId));
  return cardId === DEMO_CALL_ID ? { ...real, run: (() => demoRun(false)) as never } : real; // the dev demo card never reaches the hub
}

/** One thread's git row (null: no worktree, or the server does not know the thread). Kept fresh by that thread's events and by `useThreadTurnEnd`. */
export function useThreadGit(threadId: string): QueryShape<ThreadGit | null> {
  return useServiceQuery(gitQuery(useRuntime().client.api, threadId));
}

/** One thread's usage totals (null: the server does not know the thread). Refreshed by `useThreadTurnEnd`. */
export function useThreadCost(threadId: string): QueryShape<ThreadCost | null> {
  return useServiceQuery(costQuery(useRuntime().client.api, threadId));
}

export function useThreadCostSplit(threadId: string | null): QueryShape<ThreadCostSplit | null> {
  const api = useRuntime().client.api;
  return useServiceQuery(threadId ? costSplitQuery(api, threadId) : null);
}

/** Call with the thread's working flag: when a turn ends (true to false) the git row and cost are read again, and the cost once more COST_SETTLE_MS later (cancelled on unmount). */
export function useThreadTurnEnd(threadId: string, working: boolean): void {
  const client = useQueryClient();
  const was = useRef(working);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    if (was.current && !working) {
      void client.invalidateQueries({ queryKey: keys.git(threadId) });
      void client.invalidateQueries({ queryKey: keys.cost(threadId) });
      if (timer.current !== undefined) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = undefined;
        void client.invalidateQueries({ queryKey: keys.cost(threadId) });
      }, COST_SETTLE_MS);
    }
    was.current = working;
  }, [client, threadId, working]);
  // Unmount or another thread: drop the pending settle read and forget the old thread's working flag.
  useEffect(
    () => () => {
      if (timer.current !== undefined) clearTimeout(timer.current);
      timer.current = undefined;
      was.current = false;
    },
    [threadId],
  );
}

/** Just the draft store (no dictation), for views that hand text to a thread's draft. */
export function useDraftPort(key?: PrefKey): ComposerDeps["draftPort"] {
  const rt = useRuntime();
  return useMemo(() => draftPortFor(rt.client.prefs, key), [rt, key]);
}

/** The composer's ports: the draft store, the settings write and the dictation environment. */
export function useComposerDeps(): ComposerDeps {
  const rt = useRuntime();
  const models = useModelCatalog().data;
  return useMemo<ComposerDeps>(() => {
    const write = settingsWriterFor(rt.client.api);
    return {
      ...(models ? { models } : {}),
      draftPort: draftPortFor(rt.client.prefs),
      updateSettings: (id, patch) => write(id, patch),
      dictationEnv: createBrowserEnv(
        (() => {
          const mintToken = () => mintSttToken(rt.client.api);
          const warm = createWarmMinter(mintToken);
          return { mint: warm.mint, mintFresh: () => createWarmMinter(mintToken).mint(), refresh: warm.refresh };
        })(),
      ),
    };
  }, [rt, models]);
}

/** A feature's title and its thread, for a thread-to-thread message card. Both undefined until read or when unknown. */
export function useFeatureThread(featureId: string | null): { title: string | undefined; thread: { id: string; wolf: string } | null | undefined } {
  const api = useRuntime().client.api;
  const record = useServiceQuery(featureId ? workRecordQuery(api, featureId) : null);
  const thread = useServiceQuery(featureId ? featureThreadQuery(api, featureId) : null);
  return { title: record.data?.title, thread: thread.data };
}

/** The bound item's record and its feature's (a task's feature is its parent). Re-read when `refreshKey` changes (a turn ended) and when a read goes stale (15 s); the hub has no work-changed event. */
export function useFeatureRecords(
  boundId: string | undefined,
  refreshKey: unknown,
): { bound: WorkRecordResponse | null | undefined; feature: WorkRecordResponse | null | undefined; loading: boolean } {
  const api = useRuntime().client.api;
  const bound = useServiceQuery(boundId ? workRecordQuery(api, boundId) : null);
  const parent = bound.data && bound.data.kind !== "feature" ? (bound.data.partOf ?? null) : null;
  const feature = useServiceQuery(parent ? workRecordQuery(api, parent) : null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (!boundId) return;
    void bound.refresh();
    if (parent) void feature.refresh();
  }, [refreshKey]); // oxlint-disable-line react-hooks/exhaustive-deps
  return { bound: bound.data, feature: bound.data?.kind === "feature" ? bound.data : feature.data, loading: bound.isLoading || feature.isLoading };
}
/** One settings controller per thread, shared by the page and the bar (TH-15.3). */
export { sharedThreadSettings } from "./model/thread-settings";

/** One thread's model (stored pick, the model turns run on, fallback flag). */
export function useThreadModel(threadId: string): QueryShape<ThreadModel> {
  return useServiceQuery(queries.threadModel(useRuntime().client.api, threadId));
}

/** Sets the thread's model: `run({model: {provider, id}})`, or `run({model: null})` for the wolf default. */
export function useSetThreadModel(threadId: string): MutationShape<ThreadModel, ThreadModel> {
  return useServiceMutation(mutations.setModel(useRuntime().client.api, threadId));
}
