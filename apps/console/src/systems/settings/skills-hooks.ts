"use client";
// Settings > Skills hooks.
import { useRuntime } from "../../shared/app/app";
import { useServiceMutation, useServiceQuery, type QueryShape } from "../../shared/query/hooks";
import { skillMutations, skillQueries, type SkillDoc, type SkillRow, type SkillVersion } from "./skills-service";

export type { SkillDoc, SkillRow, SkillVersion };

function useApi() {
  return useRuntime().client.api;
}
export function useSkills(scope: string): QueryShape<SkillRow[]> {
  return useServiceQuery(skillQueries.list(useApi(), scope));
}
/** `id` null: nothing to read (a new skill). */
export function useSkill(scope: string, id: string | null): QueryShape<SkillDoc> {
  const api = useApi();
  return useServiceQuery(id === null ? null : skillQueries.doc(api, scope, id));
}
export function usePutSkill() {
  return useServiceMutation(skillMutations.put(useApi()));
}
export function useDeleteSkill() {
  return useServiceMutation(skillMutations.remove(useApi()));
}
