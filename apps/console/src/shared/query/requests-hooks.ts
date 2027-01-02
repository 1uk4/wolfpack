"use client";
import type { V1ClientError } from "@wolfpack/client";
import { useRuntime } from "../app/app";
import { refusalText } from "../app/refusal";
import type { ApprovalRow } from "../sdk";
import { useServiceMutation, useServiceQuery, type MutationShape, type QueryShape } from "./hooks";
import { requestMutations, requestQueries, type DecideManyResult } from "./requests-service";

const useApi = () => useRuntime().client.api;

export function useApprovals(): QueryShape<ApprovalRow[]> {
  return useServiceQuery(requestQueries.requests(useApi()));
}

export function useDecideRequest(): MutationShape<{ rid: string; decision: "approve" | "reject" }, unknown> {
  return useServiceMutation(requestMutations.decide(useApi()));
}

export function useDecideRequests(): MutationShape<{ decisions: { id: string; action: "approve" | "reject" }[] }, DecideManyResult> {
  return useServiceMutation(requestMutations.decideMany(useApi()));
}

/** A failed write in the owner's words: a stale etag is "Changed elsewhere", and a conflict shows the hub's own text. */
export function explainWorkError(e: V1ClientError): string {
  if (e.code === "precondition_failed") return "Changed elsewhere; reloaded.";
  if (e.code === "conflict") return e.message;
  if (e.code === "preview_stale") return "The preview changed, review it again.";
  return refusalText(e);
}
