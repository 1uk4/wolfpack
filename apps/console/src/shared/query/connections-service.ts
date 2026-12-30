import type {
  ConnectionDetailResponse,
  ConnectionTool,
  CreateConnectionBody,
  FinishSignInBody,
  GoogleClientStatus,
  ListConnectionsResponse,
  ReplaceConnectionKeyBody,
  StartSignInBody,
  ToolRule,
} from "@wolfpack/protocol";
import type { QueryKey } from "@tanstack/react-query";
import type { MutationDef, QueryDef } from "./hooks";
import type { Api } from "../sdk";

export type ConnectionsApi = Pick<
  Api["connections"],
  "list" | "get" | "create" | "replaceKey" | "disconnect" | "setRules" | "startSignIn" | "finishSignIn" | "signOut"
>;
export type ConnectionDetail = Pick<ConnectionDetailResponse, "connection" | "capturedAt" | "omitted"> & { tools: ConnectionTool[] };

const listKey = (scope: string, wolf: string): QueryKey => ["pack", "connections", scope, wolf];
const detailKey = (scope: string, wolf: string, id: string): QueryKey => ["pack", "connection", scope, wolf, id];

/** The hub's saved Google project. Only the status is ever queried: saving goes straight to the API, so the secret is never cached. */
export const googleClientQuery = (api: Api["googleClient"]): QueryDef<GoogleClientStatus> => ({
  queryKey: ["pack", "google-client"],
  queryFn: ({ signal }) => api.get(undefined, { signal }),
});

export const connectionQueries = {
  list: (api: ConnectionsApi, scope: string, wolf: string): QueryDef<ListConnectionsResponse> => ({
    queryKey: listKey(scope, wolf),
    queryFn: ({ signal }) => api.list({ path: { name: wolf } }, { signal }),
  }),
  detail: (api: ConnectionsApi, scope: string, wolf: string, id: string): QueryDef<ConnectionDetail> => ({
    queryKey: detailKey(scope, wolf, id),
    queryFn: async ({ signal }) => {
      const tools: ConnectionTool[] = [];
      let cursor: string | undefined;
      for (;;) {
        const page = await api.get({ path: { name: wolf, id }, query: { limit: 500, ...(cursor ? { cursor } : {}) } }, { signal });
        tools.push(...page.tools);
        if (!page.next) return { connection: page.connection, capturedAt: page.capturedAt, omitted: page.omitted, tools };
        cursor = page.next;
      }
    },
  }),
};

export const connectionMutations = {
  create: (api: ConnectionsApi, scope: string, wolf: string): MutationDef<CreateConnectionBody, unknown> => ({
    mutationFn: (body) => api.create({ path: { name: wolf }, body }),
    invalidate: () => [listKey(scope, wolf)],
    invalidateOnError: () => [listKey(scope, wolf)],
  }),
  replaceKey: (api: ConnectionsApi, scope: string, wolf: string): MutationDef<{ id: string; body: ReplaceConnectionKeyBody }, unknown> => ({
    mutationFn: ({ id, body }) => api.replaceKey({ path: { name: wolf, id }, body }),
    invalidate: ({ id }) => [listKey(scope, wolf), detailKey(scope, wolf, id)],
    invalidateOnError: ({ id }) => [listKey(scope, wolf), detailKey(scope, wolf, id)],
  }),
  disconnect: (api: ConnectionsApi, scope: string, wolf: string): MutationDef<{ id: string; revokeAll?: boolean }, unknown> => ({
    mutationFn: ({ id, revokeAll }) => api.disconnect({ path: { name: wolf, id }, ...(revokeAll ? { query: { revokeAll: "1" as const } } : {}) }),
    invalidate: () => [listKey(scope, wolf)],
    invalidateOnError: () => [listKey(scope, wolf)],
  }),
  startSignIn: (api: ConnectionsApi, scope: string, wolf: string): MutationDef<{ id: string; body: StartSignInBody }, unknown> => ({
    mutationFn: ({ id, body }) => api.startSignIn({ path: { name: wolf, id }, body }),
    invalidate: ({ id }) => [listKey(scope, wolf), detailKey(scope, wolf, id)],
    invalidateOnError: ({ id }) => [listKey(scope, wolf), detailKey(scope, wolf, id)],
  }),
  finishSignIn: (api: ConnectionsApi, scope: string, wolf: string): MutationDef<{ id: string; body: FinishSignInBody }, unknown> => ({
    mutationFn: ({ id, body }) => api.finishSignIn({ path: { name: wolf, id }, body }),
    invalidate: ({ id }) => [listKey(scope, wolf), detailKey(scope, wolf, id)],
    invalidateOnError: ({ id }) => [listKey(scope, wolf), detailKey(scope, wolf, id)],
  }),
  signOut: (api: ConnectionsApi, scope: string, wolf: string): MutationDef<{ id: string }, unknown> => ({
    mutationFn: ({ id }) => api.signOut({ path: { name: wolf, id } }),
    invalidate: ({ id }) => [listKey(scope, wolf), detailKey(scope, wolf, id)],
    invalidateOnError: ({ id }) => [listKey(scope, wolf), detailKey(scope, wolf, id)],
  }),
  setRules: (api: ConnectionsApi, scope: string, wolf: string): MutationDef<{ id: string; rules: ToolRule[] }, unknown> => ({
    mutationFn: ({ id, rules }) => api.setRules({ path: { name: wolf, id }, body: { rules } }),
    invalidate: ({ id }) => [detailKey(scope, wolf, id)],
    invalidateOnError: ({ id }) => [detailKey(scope, wolf, id)],
  }),
};
