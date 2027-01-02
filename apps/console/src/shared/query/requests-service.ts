// The owner's pending approval requests and their answers, shared by Work (the item page) and the Needs you page.
import type { QueryKey } from "@tanstack/react-query";
import type { Api, ApprovalRow } from "../sdk";
import type { MutationDef, QueryDef } from "./hooks";

export const requestKeys = {
  requests: (): QueryKey => ["work", "requests"],
};

/** What a decision changes: the requests, the Needs you list, and what an approval may have done to any item (archive, reassign, graduate). */
const decided = (): readonly QueryKey[] => [requestKeys.requests(), ["work", "item"], ["work", "list"], ["needs-you", "list"]];
const refused = (): readonly QueryKey[] => [requestKeys.requests(), ["needs-you", "list"]];

export type DecideManyResult = { results: ({ id: string; ok: true } | { id: string; ok: false; error: { code: string; message: string } })[] };

async function settle(api: Api, rid: string, fn: () => Promise<unknown>): Promise<unknown> {
  try {
    return await fn();
  } catch (e) {
    if ((e as { code?: string } | null)?.code === "conflict") {
      const still = await api.work.listRequests({ query: { include: "message" } }).then(
        (l) => l.requests.some((r) => r.id === rid && r.status === "pending"),
        () => true,
      );
      if (!still) throw new Error("Already settled by someone else.");
    }
    throw e;
  }
}

export const requestQueries = {
  /** The pending approval requests (archive, graduate, reassign, conflict, message). */
  requests: (api: Api): QueryDef<ApprovalRow[]> => ({
    queryKey: requestKeys.requests(),
    queryFn: async () =>
      (await api.work.listRequests({ query: { include: "message" } })).requests.filter(
        (r): r is ApprovalRow => r.kind !== "tool_call" && r.status === "pending",
      ),
  }),
};

export const requestMutations = {
  /** Approve or reject a pending request. A 409 reads "Already settled" only when the request is no longer pending; any other conflict keeps the hub's text. */
  decide: (api: Api): MutationDef<{ rid: string; decision: "approve" | "reject" }, unknown> => ({
    mutationFn: (v) =>
      settle(api, v.rid, () =>
        v.decision === "approve" ? api.work.approveRequest({ path: { rid: v.rid } }) : api.work.rejectRequest({ path: { rid: v.rid }, body: {} }),
      ),
    invalidate: decided,
    invalidateOnError: refused,
  }),
  /** Approve or reject many pending requests in one call; each id answers on its own, so a failed one never blocks the rest. */
  decideMany: (api: Api): MutationDef<{ decisions: { id: string; action: "approve" | "reject" }[] }, DecideManyResult> => ({
    mutationFn: (v) => api.work.decideRequests({ body: v }),
    invalidate: decided,
    invalidateOnError: refused,
  }),
};
