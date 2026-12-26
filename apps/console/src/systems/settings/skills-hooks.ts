"use client";
// Settings > Skills hooks.
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useRuntime } from "../../shared/app/app";
import { useServiceMutation, useServiceQuery, type QueryShape } from "../../shared/query/hooks";
import { mayHaveWritten, skillMutations, skillQueries, type SkillDoc, type SkillRow, type SkillVersion } from "./skills-service";

export { mayHaveWritten };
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
/** Reads a skill from the source now; rejects when it can't be read (a refetch would not). */
export function useReadSkill(): (scope: string, id: string) => Promise<SkillDoc> {
  const api = useApi();
  const client = useQueryClient();
  return useCallback(
    async (scope, id) => {
      const def = skillQueries.doc(api, scope, id);
      await client.cancelQueries({ queryKey: def.queryKey });
      return client.fetchQuery({ ...def, staleTime: 0 });
    },
    [api, client],
  );
}
export function usePutSkill() {
  return useServiceMutation(skillMutations.put(useApi()));
}
export function useDeleteSkill() {
  return useServiceMutation(skillMutations.remove(useApi()));
}
