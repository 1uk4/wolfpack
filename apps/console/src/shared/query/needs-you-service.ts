// The needs-you service (decision 0105): what waits for the owner (GET /v1/needs-you) and the approve / reject of an approval row. It lives with the
// shared query layer, not in a system, because the bell is the shell's and works with any system switched off. The list keeps a device copy, so the
// bell can show what was waiting while the hub is out of reach (the bell turns the actions off on a stored copy). Nothing here reads the route.
import type { QueryKey } from "@tanstack/react-query";
import type { Answer, Api } from "../sdk";
import type { ServiceEvents } from "./event-bridge";
import type { MutationDef, QueryDef } from "./hooks";

export type NeedsYouList = Answer<Api["needsYou"]["list"]>;

/** The hub topic that maps to needs-you.changed (shared/events/hub.ts). */
export const NEEDS_YOU_TOPIC = "needs-you";

export const keys = {
  list: (): QueryKey => ["needs-you", "list"],
};

export const queries = {
  list: (api: Api): QueryDef<NeedsYouList> => ({ queryKey: keys.list(), queryFn: ({ signal }) => api.needsYou.list({}, { signal }), meta: { persist: true } }),
  /** The needs-you row of a message request carries no text; the request list does. Not kept on the device. */
  messageText: (api: Api, rid: string): QueryDef<string> => ({
    queryKey: ["needs-you", "message", rid],
    queryFn: async () => {
      const found = (await api.work.listRequests()).requests.find((r) => r.id === rid);
      if (found?.kind !== "message") throw new Error("This request is no longer pending.");
      return found.text;
    },
  }),
};

export const mutations = {
  /** Dismisses a loop's needs-you item (POST /v1/work/:id/loop/attention/clear). */
  clearLoop: (api: Api): MutationDef<{ workId: string }, unknown> => ({
    mutationFn: (v) => api.work.clearLoopAttention({ path: { id: v.workId } }),
    invalidate: () => [keys.list()],
    invalidateOnError: () => [keys.list()],
  }),
  /** Approves a pending request, or rejects it with the owner's reason (optional). */
  decide: (api: Api): MutationDef<{ rid: string; decision: "approve" | "reject"; reason?: string }, unknown> => ({
    mutationFn: (v) =>
      v.decision === "approve"
        ? api.work.approveRequest({ path: { rid: v.rid } })
        : api.work.rejectRequest({ path: { rid: v.rid }, body: v.reason?.trim() ? { reason: v.reason.trim() } : {} }),
    invalidate: () => [keys.list()],
    invalidateOnError: () => [keys.list()],
  }),
};

export const events: ServiceEvents = {
  topics: {
    [NEEDS_YOU_TOPIC]: { keys: () => [keys.list()] },
    // An approval or graduation settles a pending request, so the count drops with it (the hub's own needs-you frame may lag or be missed).
    "work.items": { keys: (ev) => (ev.type === "work.graduated" || ev.type === "request.decided" || ev.type === "stream.resync" ? [keys.list()] : []) },
  },
};
export const needsYouEvents = events;
