"use client";
// The needs-you hooks: what the shell's bell calls for data.
import { useRuntime } from "../app/app";
import { useNoticed, useServiceMutation, useServiceQuery, type QueryShape } from "./hooks";
import { mutations, queries, type NeedsYouList } from "./needs-you-service";

export type { NeedsYouList };

/** What waits for the owner, kept fresh by the `needs-you` topic. */
export function useNeedsYou(): QueryShape<NeedsYouList> {
  return useServiceQuery(queries.list(useRuntime().client.api));
}

/** The whole text of a pending message request: no data until it is read (or for no request), an error when it cannot be. */
export function useMessageRequestText(requestId: string | undefined): QueryShape<string> {
  const api = useRuntime().client.api;
  return useServiceQuery(requestId ? queries.messageText(api, requestId) : null);
}

/** Approve or reject one approval row; `run({ rid, decision, reason }, "Approved")` shows the note on success and the hub's refusal on failure. */
export function useNeedsYouDecision() {
  return useNoticed(useServiceMutation(mutations.decide(useRuntime().client.api)));
}

/** Clear a loop's needs-you item; `run({ workId }, "Cleared")`. */
export function useNeedsYouClearLoop() {
  return useNoticed(useServiceMutation(mutations.clearLoop(useRuntime().client.api)));
}
