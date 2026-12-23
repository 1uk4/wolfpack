"use client";
// Updates' hooks: the only thing Updates' views (and the shell's update banner) call for data.
import { useRuntime } from "../../shared/app/app";
import { useServiceMutation, useServiceQuery, type MutationShape, type QueryShape } from "../../shared/query/hooks";
import type { UpdatesView } from "../../shared/sdk";
import { mutations, queries, type MachineCommand, type NotesView, type NotesWant } from "./service";

export type { MachineCommand, NotesView, NotesWant };

function useApi() {
  return useRuntime().client.api;
}

/** The hub and each machine with what they run and the newer release. */
export function useUpdates(): QueryShape<UpdatesView> {
  return useServiceQuery(queries.status(useApi()));
}

/** Release notes of one release; `null` asks nothing. */
export function useNotes(want: NotesWant | null): QueryShape<NotesView> {
  const api = useApi();
  return useServiceQuery(want ? queries.notes(api, want) : null);
}

export function useMachineCommand(): MutationShape<{ machine: string; body: MachineCommand }, unknown> {
  return useServiceMutation(mutations.command(useApi()));
}
