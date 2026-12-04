"use client";
// Work's hooks: the only thing Work's views call for data. Each one takes its ids as arguments (never the route), so the same hook can run twice
// at once with different ids. Query hooks return { data, error, isLoading, isFetching, refresh }; mutation hooks { run, busy, error }.
import type { V1ClientError } from "@wolfpack/client";
import { useRuntime } from "../../shared/app/app";
import { refusalText } from "../../shared/app/refusal";
import { useServiceMutation, useServiceQuery, type MutationShape, type QueryShape } from "../../shared/query/hooks";
import type { ApprovalRow, GraduationView } from "../../shared/sdk";
import { mutations, queries, type UpdateVars, type WorkDetail, type WorkList, type WorkspaceOption } from "./service";

export type { WorkDetail, WorkList, WorkspaceOption, UpdateVars };

function useApi() {
	return useRuntime().client.api;
}

export function useWorkspaces(): QueryShape<WorkspaceOption[]> {
	return useServiceQuery(queries.workspaces(useApi()));
}

/** Every item of a workspace; `retired` also loads graduated and archived ones. `null`: nothing to load yet. */
export function useWorkList(workspace: string | null, retired: boolean): QueryShape<WorkList> {
	const api = useApi();
	return useServiceQuery(workspace === null ? null : queries.list(api, workspace, { retired }));
}

/** One item with its document, Record, children and dependencies. */
export function useWorkItem(id: string | null): QueryShape<WorkDetail> {
	const api = useApi();
	return useServiceQuery(id === null ? null : queries.item(api, id));
}

export function useMoveTargets(workspace: string, enabled: boolean): QueryShape<WorkList> {
	const api = useApi();
	return useServiceQuery(enabled ? queries.moves(api, workspace) : null);
}

export function useApprovals(): QueryShape<ApprovalRow[]> {
	return useServiceQuery(queries.requests(useApi()));
}

export function useGraduation(id: string | null): QueryShape<GraduationView> {
	const api = useApi();
	return useServiceQuery(id === null ? null : queries.graduation(api, id));
}

export function useWorkWolves(): QueryShape<string[]> {
	return useServiceQuery(queries.wolves(useApi()));
}

export function useUpdateWork(): MutationShape<UpdateVars, unknown> {
	return useServiceMutation(mutations.update(useApi()));
}
export function useHoldWork(): MutationShape<{ id: string; etag: string }, unknown> {
	return useServiceMutation(mutations.hold(useApi()));
}
export function useUnholdWork(): MutationShape<{ id: string; etag: string }, unknown> {
	return useServiceMutation(mutations.unhold(useApi()));
}
export function useDecideRequest(): MutationShape<{ rid: string; decision: "approve" | "reject" }, unknown> {
	return useServiceMutation(mutations.decide(useApi()));
}
export function usePreviewGraduation(): MutationShape<{ id: string }, unknown> {
	return useServiceMutation(mutations.previewGraduation(useApi()));
}
export function useConfirmGraduation(): MutationShape<{ id: string; token: string }, unknown> {
	return useServiceMutation(mutations.confirmGraduation(useApi()));
}

/** A failed write in the owner's words: a stale etag is "Changed elsewhere", and a conflict shows the hub's own text. */
export function explainWorkError(e: V1ClientError): string {
	if (e.code === "precondition_failed") return "Changed elsewhere; reloaded.";
	if (e.code === "conflict") return e.message;
	if (e.code === "preview_stale") return "The preview changed, review it again.";
	return refusalText(e);
}
