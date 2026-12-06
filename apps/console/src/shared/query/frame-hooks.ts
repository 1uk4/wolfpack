"use client";
// Frame hooks any system may use. Parameters only: nothing here reads the route.
import type { AnyThreadSummary } from "@wolfpack/protocol";
import { useRuntime } from "../app/app";
import { queries, type FeatureChildren } from "./frame-service";
import { useServiceQuery, type QueryShape } from "./hooks";

/** One wolf's threads (every wolf's when `wolf` is omitted), each with its `status`; refreshed on thread events. */
export function useWolfThreads(wolf?: string): QueryShape<AnyThreadSummary[]> {
	return useServiceQuery(queries.wolfThreads(useRuntime().client.api, wolf));
}

/** The ids of a feature's child work items; empty until loaded or with no feature. */
export function useFeatureChildIds(feature?: string): FeatureChildren {
	const q = useServiceQuery(feature ? queries.featureChildIds(useRuntime().client.api, feature) : null);
	return q.data ?? NONE;
}
const NONE: FeatureChildren = { ids: [], truncated: false };
