// Workspaces' service: query keys and queries over the SDK's `/v1` workspaceApi. Ids come in as parameters; views use hooks.ts.
import type { QueryDef } from "../../shared/query/hooks";
import type { Api } from "../../shared/sdk";

export const keys = {
	all: ["workspaces"] as const,
	machines: () => ["workspaces", "machines"] as const,
	changes: (threadId: string) => ["workspaces", "changes", threadId] as const,
	tree: (wolf: string, root: string) => ["workspaces", "tree", wolf, root] as const,
	diff: (wolf: string, setId: string, path: string) => ["workspaces", "diff", wolf, setId, path] as const,
};

export interface MachineRow { machine: string; wolves: string[] }

export const queries = {
	/** Wolves grouped by the machine they run on. */
	machines: (api: Api): QueryDef<MachineRow[]> => ({
		queryKey: keys.machines(),
		queryFn: async () => {
			const by = new Map<string, string[]>();
			for (const w of (await api.wolves.list()).items) by.set(w.machine ?? "this machine", [...(by.get(w.machine ?? "this machine") ?? []), w.name]);
			return [...by].map(([machine, wolves]) => ({ machine, wolves }));
		},
	}),
	changes: (api: Api, threadId: string): QueryDef<Awaited<ReturnType<Api["workspaceApi"]["changes"]>>["sets"]> => ({
		queryKey: keys.changes(threadId),
		queryFn: async ({ signal }) => (await api.workspaceApi.changes({ path: { id: threadId } }, { signal })).sets,
	}),
	tree: (api: Api, wolf: string, root: string): QueryDef<Record<string, unknown>> => ({
		queryKey: keys.tree(wolf, root),
		queryFn: ({ signal }) => api.workspaceApi.tree({ path: { name: wolf }, query: { root, fresh: "1" } }, { signal }),
	}),
	diff: (api: Api, wolf: string, setId: string, path: string): QueryDef<string> => ({
		queryKey: keys.diff(wolf, setId, path),
		queryFn: async ({ signal }) => (await api.workspaceApi.diff({ path: { name: wolf }, query: { set: setId, path } }, { signal })).diff,
	}),
};
