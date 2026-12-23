"use client";
// The one source for "the wolves" (names, retired ones left out): the memory picker and the panel scope chip both read it.
import { useRuntime } from "./app/app";
import { queries } from "./query/frame-service";
import { useServiceQuery, type QueryShape } from "./query/hooks";

export function useWolfNames(): QueryShape<string[]> {
  return useServiceQuery(queries.wolfNames(useRuntime().client.api));
}
