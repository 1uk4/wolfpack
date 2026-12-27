"use client";
// The needs-you hooks: what the shell's bell calls for data.
import { useRuntime } from "../app/app";
import { unwrap, useNoticed, useServiceMutation, useServiceQuery, type QueryShape } from "./hooks";
import { mutations, queries, type NeedsYouList } from "./needs-you-service";

export type { NeedsYouList };

/** What waits for the owner, kept fresh by the `needs-you` topic. */
export function useNeedsYou(): QueryShape<NeedsYouList> {
  return useServiceQuery(queries.list(useRuntime().client.api));
}

/** Approve or reject one approval row; `run({ rid, decision, reason }, "Approved")` shows the note on success and the hub's refusal on failure. */
export function useNeedsYouDecision() {
  return useNoticed(useServiceMutation(mutations.decide(useRuntime().client.api)));
}

/** Clear a loop's needs-you item; `run({ workId }, "Cleared")`. */
export function useNeedsYouClearLoop() {
  return useNoticed(useServiceMutation(mutations.clearLoop(useRuntime().client.api)));
}

/** Send or decline one wolf message; resolves with the hub's answer and throws its refusal, for a row that keeps its own state. */
export function useMessageDecision() {
  const { run } = useServiceMutation(mutations.decideMessage(useRuntime().client.api));
  return (id: string, action: "send" | "decline") => unwrap(run({ id, action }));
}
