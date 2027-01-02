import type { QueryKey } from "@tanstack/react-query";
import type { MutationDef, QueryDef } from "./hooks";
import type { Api } from "../sdk";
import type { ShownAsk } from "../tool-ask/tool-action";

export type ToolAskApi = Pick<Api["work"], "getRequest" | "listRequests" | "approveRequest" | "rejectRequest">;

export const toolAskKeys = {
  all: ["tool-ask"] as const,
  one: (id: string): QueryKey => ["tool-ask", "one", id],
  pending: (): QueryKey => ["tool-ask", "pending"],
};

const code = (e: unknown) => (e as { code?: string } | null)?.code;

export const toolAskQueries = {
  one: (api: ToolAskApi, id: string): QueryDef<ShownAsk | null> => ({
    queryKey: toolAskKeys.one(id),
    queryFn: async () => {
      try {
        const { request } = await api.getRequest({ path: { rid: id } });
        return request.kind === "tool_call" ? { ...request.ask, connection: request.connection, helperUser: request.helperUser } : null;
      } catch (e) {
        if (code(e) === "not_found") return null;
        throw e;
      }
    },
  }),
  pending: (api: ToolAskApi): QueryDef<string[]> => ({
    queryKey: toolAskKeys.pending(),
    queryFn: async () => {
      try {
        const { requests } = await api.listRequests({ query: { include: "tool_call" } });
        return requests.filter((r) => r.kind === "tool_call" && r.status === "pending").map((r) => r.id);
      } catch (e) {
        if (code(e) === "invalid_request") return [];
        throw e;
      }
    },
  }),
};

export const toolAskMutations = {
  decide: (api: ToolAskApi): MutationDef<{ id: string; allow: boolean }, unknown> => ({
    mutationFn: ({ id, allow }) => (allow ? api.approveRequest({ path: { rid: id } }) : api.rejectRequest({ path: { rid: id }, body: {} })),
    invalidate: () => [toolAskKeys.all, ["needs-you", "list"]],
    invalidateOnError: () => [toolAskKeys.all, ["needs-you", "list"]],
  }),
};
