"use client";
// A wolf's skills for the frame: the same query (and key) as Settings > Skills, so one cache serves both and a pack skill change refreshes it.
import { skillQueries, type SkillRow } from "../../systems/settings/service";
import { useRuntime } from "../app/app";
import { useServiceQuery, type QueryShape } from "./hooks";

export type { SkillRow };

/** `wolf` null: ask nothing yet. */
export function useWolfSkills(wolf: string | null): QueryShape<SkillRow[]> {
  const api = useRuntime().client.api;
  return useServiceQuery(wolf ? skillQueries.list(api, wolf) : null);
}
