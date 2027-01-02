"use client";
// The needs-you hooks: what the shell and the Needs you page call for data.
import { useRuntime } from "../app/app";
import { unwrap, useServiceMutation, useServiceQuery, type QueryShape } from "./hooks";
import { mutations, queries, type NeedsYouList } from "./needs-you-service";

export type { NeedsYouList };

/** What waits for the owner, kept fresh by the `needs-you` topic. */
export function useNeedsYou(): QueryShape<NeedsYouList> {
  return useServiceQuery(queries.list(useRuntime().client.api));
}

/** The first `pages` pages of the list; null: nothing asked. */
export function useNeedsYouPages(pages: number | null): QueryShape<NeedsYouList> {
  const api = useRuntime().client.api;
  return useServiceQuery(pages === null ? null : queries.pages(api, pages));
}

/** Clear a loop's needs-you item. */
export function useClearLoop() {
  return useServiceMutation(mutations.clearLoop(useRuntime().client.api));
}

/** Send or decline one wolf message; resolves with the hub's answer and throws its refusal, for a row that keeps its own state. */
export function useMessageDecision() {
  const { run } = useServiceMutation(mutations.decideMessage(useRuntime().client.api));
  return (id: string, action: "send" | "decline") => unwrap(run({ id, action }));
}
