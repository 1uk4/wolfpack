"use client";
// Settings' hooks: the only thing the Settings sections (and the shell's appearance applier) call for data. A wolf's name comes in as an argument.
import { useRuntime } from "../../shared/app/app";
import { useServiceMutation, useServiceQuery, type MutationShape, type QueryShape } from "../../shared/query/hooks";
import type { ConsoleSettings } from "./model/console-settings";
import { mutations, queries, type HubSettings, type ModelCatalog, type PromptList, type SystemMaps, type WolfEntry, type WolfTiers } from "./service";

export type { HubSettings, ModelCatalog, PromptList, SystemMaps, WolfEntry };

function useApi() {
	return useRuntime().client.api;
}
function usePrefs() {
	return useRuntime().client.prefs;
}

export function useHubSettings(): QueryShape<HubSettings> {
	return useServiceQuery(queries.hub(useApi()));
}
export function useModelCatalog(): QueryShape<ModelCatalog> {
	return useServiceQuery(queries.models(useApi()));
}
/** The saved `console.settings` object. */
export function useConsoleSettings(): QueryShape<ConsoleSettings> {
	return useServiceQuery(queries.console(usePrefs()));
}
export function useWolfNames(): QueryShape<{ wolves: string[] | null }> {
	return useServiceQuery(queries.wolves(useApi()));
}
export function useWolfEntry(name: string): QueryShape<WolfEntry> {
	return useServiceQuery(queries.wolf(useApi(), name));
}
export function useWolfPrompts(name: string): QueryShape<PromptList> {
	return useServiceQuery(queries.prompts(useApi(), name));
}

/** Which model each tier resolved to; an error just leaves the tier names bare. */
export function useWolfTiers(name: string): QueryShape<WolfTiers> {
	return useServiceQuery(queries.tiers(useApi(), name));
}

export function useSystemMaps(name: string): QueryShape<SystemMaps> {
	return useServiceQuery(queries.maps(useApi(), name));
}

export function useSaveSetting(): MutationShape<{ key: string; value: unknown }, ConsoleSettings> {
	return useServiceMutation(mutations.saveSetting(usePrefs()));
}
export function useSaveAppearance(): MutationShape<{ patch: Record<string, unknown> }, ConsoleSettings> {
	return useServiceMutation(mutations.saveAppearance(usePrefs()));
}
export function useSavePrompt() {
	return useServiceMutation(mutations.savePrompt(useApi()));
}
export function useResetPrompt() {
	return useServiceMutation(mutations.resetPrompt(useApi()));
}
export function useUpdateWolf() {
	return useServiceMutation(mutations.updateWolf(useApi()));
}
