// Settings' service (decision 0105): the hub's model catalog and settings, a wolf's models and prompts, and the `console.settings` pref, with the writes
// of the Settings page. Nothing here reads the route or the runtime: the api or the prefs client comes in as a parameter. The console pref is read and
// written whole by ./api (one write at a time across the whole page, see there); here it is only a query and two mutations. The model catalog and the wolf
// names keep a device copy for offline reading; the hub config, prompts, a wolf's settings and the console pref never do.
import type { QueryKey } from "@tanstack/react-query";
import type { BrowserClient } from "@wolfpack/client/browser";
import type { MutationDef, QueryDef } from "../../shared/query/hooks";
import type { Answer, Api } from "../../shared/sdk";
import { readConsoleSettings, saveAppearance, saveSettingsKey } from "./api";
import type { ConsoleSettings } from "./model/console-settings";

type Prefs = BrowserClient["prefs"];
export type ModelCatalog = Answer<Api["models"]["list"]>;
export type HubSettings = { settings: Answer<Api["settings"]["get"]> | null };
export type WolfEntry = Answer<Api["wolves"]["get"]>;
export type WolfTiers = Answer<Api["wolves"]["settingsView"]>;
export type SystemMaps = Answer<Api["wolves"]["systemMaps"]>;
export type PromptList = Answer<Api["wolves"]["listPrompts"]>;

export const keys = {
	all: ["settings"] as const,
	hub: (): QueryKey => ["settings", "hub"],
	models: (): QueryKey => ["settings", "models"],
	console: (): QueryKey => ["settings", "console"],
	wolves: (): QueryKey => ["settings", "wolves"],
	wolf: (name: string): QueryKey => ["settings", "wolf", name],
	tiers: (name: string): QueryKey => ["settings", "tiers", name],
	maps: (name: string): QueryKey => ["settings", "system-maps", name],
	prompts: (name: string): QueryKey => ["settings", "prompts", name],
};

/** Runs the read; a refusal for a caller who is not the owner is an answer ("nothing to show"), not an error. */
async function orNull<T>(read: () => Promise<T>): Promise<T | null> {
	try {
		return await read();
	} catch (e) {
		if ((e as { code?: string } | null)?.code === "forbidden") return null;
		throw e;
	}
}

export const queries = {
	/** The hub's version, minimum client and config (secrets as set / not set). `settings: null`: the caller is not the owner. */
	hub: (api: Api): QueryDef<HubSettings> => ({ queryKey: keys.hub(), queryFn: async ({ signal }) => ({ settings: await orNull(() => api.settings.get(undefined, { signal })) }) }),
	models: (api: Api): QueryDef<ModelCatalog> => ({ queryKey: keys.models(), queryFn: ({ signal }) => api.models.list(undefined, { signal }), meta: { persist: true } }),
	/** The saved `console.settings` object. Read fresh; not kept on the device. */
	console: (prefs: Prefs): QueryDef<ConsoleSettings> => ({ queryKey: keys.console(), queryFn: () => readConsoleSettings(prefs) }),
	/** The wolves' names. `wolves: null`: the caller is not the owner. */
	wolves: (api: Api): QueryDef<{ wolves: string[] | null }> => ({
		queryKey: keys.wolves(),
		queryFn: async ({ signal }) => {
			const page = await orNull(() => api.wolves.list(undefined, { signal }));
			return { wolves: page ? page.items.map((w) => String((w as { name?: unknown }).name ?? "")).filter(Boolean) : null };
		},
		meta: { persist: true },
	}),
	wolf: (api: Api, name: string): QueryDef<WolfEntry> => ({ queryKey: keys.wolf(name), queryFn: ({ signal }) => api.wolves.get({ path: { name } }, { signal }) }),
	tiers: (api: Api, name: string): QueryDef<WolfTiers> => ({ queryKey: keys.tiers(name), queryFn: ({ signal }) => api.wolves.settingsView({ path: { name } }, { signal }) }),
	maps: (api: Api, name: string): QueryDef<SystemMaps> => ({ queryKey: keys.maps(name), queryFn: ({ signal }) => api.wolves.systemMaps({ path: { name } }, { signal }) }),
	prompts: (api: Api, name: string): QueryDef<PromptList> => ({ queryKey: keys.prompts(name), queryFn: ({ signal }) => api.wolves.listPrompts({ path: { name } }, { signal }) }),
};

const STALE = ["precondition_failed", "conflict"];

export const mutations = {
	/** Sets one key of `console.settings` (read, merged, written). Resolves with the saved object. */
	saveSetting: (prefs: Prefs): MutationDef<{ key: string; value: unknown }, ConsoleSettings> => ({
		mutationFn: (v) => saveSettingsKey(prefs, v.key, v.value),
		invalidate: () => [keys.console()],
	}),
	/** Changes some fields of the appearance record; a null value unsets that field. Resolves with the saved object. */
	saveAppearance: (prefs: Prefs): MutationDef<{ patch: Record<string, unknown> }, ConsoleSettings> => ({
		mutationFn: (v) => saveAppearance(prefs, v.patch),
		invalidate: () => [keys.console()],
	}),
	/** Saves a prompt with the etag the list loaded (If-Match). */
	savePrompt: (api: Api): MutationDef<{ name: string; id: string; text: string; etag: string }, unknown> => ({
		mutationFn: (v) => api.wolves.putPrompts({ path: { name: v.name, id: v.id }, body: { text: v.text } }, { ifMatch: v.etag }),
		invalidate: (v) => [keys.prompts(v.name)],
		invalidateOnError: (v, e) => (STALE.includes(e.code) ? [keys.prompts(v.name)] : []),
	}),
	resetPrompt: (api: Api): MutationDef<{ name: string; id: string; etag: string }, unknown> => ({
		mutationFn: (v) => api.wolves.resetPrompt({ path: { name: v.name, id: v.id } }, { ifMatch: v.etag }),
		invalidate: (v) => [keys.prompts(v.name)],
		invalidateOnError: (v, e) => (STALE.includes(e.code) ? [keys.prompts(v.name)] : []),
	}),
	/** Changes a wolf's models, with the etag the wolf loaded. */
	updateWolf: (api: Api): MutationDef<{ name: string; body: Record<string, unknown>; etag: string }, unknown> => ({
		mutationFn: (v) => api.wolves.update({ path: { name: v.name }, body: v.body }, { ifMatch: v.etag }),
		invalidate: (v) => [keys.wolf(v.name)],
		invalidateOnError: (v, e) => (STALE.includes(e.code) ? [keys.wolf(v.name)] : []),
	}),
};
