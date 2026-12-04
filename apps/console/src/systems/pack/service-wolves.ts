// The wolf page's service: one wolf's pack entry, its prompts and the writes on them. Prompt writes send the prompt's own etag as If-Match;
// the wolf update and retire send the pack etag the entry loaded with.
import type { MutationDef, QueryDef } from "../../shared/query/hooks";
import type { Api } from "../../shared/sdk";
import { keys } from "./service";

export interface WolfEntry { etag: string; wolf: Record<string, unknown> }
export type PromptRow = Awaited<ReturnType<Api["wolves"]["listPrompts"]>>["prompts"][number];

/** What the wolf-host settings save says (kept for when the settings op is wired; the wording is the one the owner sees today). */
export const SETTINGS_SAVED = (wolf: string): string => `Saved to wolf.yaml for ${wolf} only. Takes effect after the wolf restarts.`;
export const SETTINGS_NOT_SAVED = "Couldn't save; nothing changed.";

const wolfKey = (name: string) => ["pack", "wolf", name] as const;
const promptsKey = (name: string) => ["pack", "wolf", name, "prompts"] as const;

export const wolfQueries = {
	wolf: (api: Api, name: string): QueryDef<WolfEntry> => ({
		queryKey: [...wolfKey(name)],
		queryFn: async ({ signal }) => {
			const r = await api.wolves.get({ path: { name } }, { signal });
			return { etag: r.etag, wolf: r.wolf };
		},
	}),
	prompts: (api: Api, name: string): QueryDef<PromptRow[]> => ({
		queryKey: [...promptsKey(name)],
		queryFn: async ({ signal }) => (await api.wolves.listPrompts({ path: { name } }, { signal })).prompts,
	}),
};

export const wolfMutations = {
	putPrompt: (api: Api): MutationDef<{ name: string; id: string; text: string; etag: string }, unknown> => ({
		mutationFn: (v) => api.wolves.putPrompts({ path: { name: v.name, id: v.id }, body: { text: v.text } }, { ifMatch: v.etag }),
		invalidate: (v) => [[...promptsKey(v.name)]],
		invalidateOnError: (v, e) => (e.code === "conflict" ? [[...promptsKey(v.name)]] : []),
	}),
	resetPrompt: (api: Api): MutationDef<{ name: string; id: string; etag: string }, unknown> => ({
		mutationFn: (v) => api.wolves.resetPrompt({ path: { name: v.name, id: v.id } }, { ifMatch: v.etag }),
		invalidate: (v) => [[...promptsKey(v.name)]],
		invalidateOnError: (v, e) => (e.code === "conflict" ? [[...promptsKey(v.name)]] : []),
	}),
	updateWolf: (api: Api): MutationDef<{ name: string; body: Record<string, unknown>; etag: string }, unknown> => ({
		mutationFn: (v) => api.wolves.update({ path: { name: v.name }, body: v.body }, { ifMatch: v.etag }),
		invalidate: (v) => [[...wolfKey(v.name)], keys.wolves(), keys.machines()],
		invalidateOnError: (v, e) => (e.code === "precondition_failed" || e.code === "conflict" ? [[...wolfKey(v.name)]] : []),
	}),
	retireWolf: (api: Api): MutationDef<{ name: string; etag: string; reassignTo?: string }, unknown> => ({
		mutationFn: (v) => api.wolves.retire({ path: { name: v.name }, ...(v.reassignTo ? { body: { reassignTo: v.reassignTo } } : {}) }, { ifMatch: v.etag }),
		invalidate: (v) => [[...wolfKey(v.name)], keys.wolves(), keys.machines(), keys.health()],
		invalidateOnError: (v, e) => (e.code === "precondition_failed" || e.code === "conflict" ? [[...wolfKey(v.name)], keys.wolves()] : []),
	}),
};
