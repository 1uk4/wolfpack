"use client";
// The wolf page's hooks (the only data calls its view makes).
import { useRuntime } from "../../shared/app/app";
import { useServiceMutation, useServiceQuery, type QueryShape } from "../../shared/query/hooks";
import { wolfMutations, wolfQueries, type PromptRow, type WolfEntry } from "./service-wolves";

export type { PromptRow, WolfEntry };

const useApi = () => useRuntime().client.api;

export function useWolf(name: string): QueryShape<WolfEntry> {
	return useServiceQuery(wolfQueries.wolf(useApi(), name));
}
export function useWolfPrompts(name: string): QueryShape<PromptRow[]> {
	return useServiceQuery(wolfQueries.prompts(useApi(), name));
}
export function usePutPrompt() {
	return useServiceMutation(wolfMutations.putPrompt(useApi()));
}
export function useResetPrompt() {
	return useServiceMutation(wolfMutations.resetPrompt(useApi()));
}
export function useUpdateWolf() {
	return useServiceMutation(wolfMutations.updateWolf(useApi()));
}
export function useRetireWolfTo() {
	return useServiceMutation(wolfMutations.retireWolf(useApi()));
}
