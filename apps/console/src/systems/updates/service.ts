// Updates' service (decision 0105): what the hub and each machine run, release notes, and the two machine commands. Nothing here reads the route or
// the runtime. The status is read again on the `updates.status` topic (the hub emits it when a machine starts an update). Nothing is kept on the device.
import type { QueryKey } from "@tanstack/react-query";
import type { ServiceEvents } from "../../shared/query/event-bridge";
import type { MutationDef, QueryDef } from "../../shared/query/hooks";
import { ranCommand } from "../../shared/app/command-result";
import type { Answer, Api, UpdatesView } from "../../shared/sdk";

export type NotesView = Answer<Api["updates"]["notes"]>;
export interface NotesWant {
  component: string;
  version: string;
}

export const keys = {
  all: ["updates"] as const,
  status: (): QueryKey => ["updates", "status"],
  notes: (w: NotesWant): QueryKey => ["updates", "notes", w.component, w.version],
};

export const queries = {
  /** The hub and each machine with what they run and the newer release. */
  status: (api: Api): QueryDef<UpdatesView> => ({ queryKey: keys.status(), queryFn: () => api.updates.get() }),
  /** Release notes of one release. */
  notes: (api: Api, w: NotesWant): QueryDef<NotesView> => ({
    queryKey: keys.notes(w),
    queryFn: () => api.updates.notes({ query: { component: w.component as "hubd", version: w.version } }),
  }),
};

export type MachineCommand = { kind: "update.run"; args: { component: string; clearFailed?: boolean } } | { kind: "workerd.restart" };

export const mutations = {
  /** Sends a command to a machine. A machine that did not run it throws in plain words (`ranCommand`). The status is read again afterwards. */
  command: (api: Api): MutationDef<{ machine: string; body: MachineCommand }, unknown> => ({
    mutationFn: (v) => ranCommand(api.machines.command({ path: { id: v.machine }, body: v.body })),
    invalidate: () => [keys.status()],
    invalidateOnError: () => [keys.status()],
  }),
};

export const events: ServiceEvents = {
  topics: { "updates.status": { keys: () => [keys.status()] } },
};
export const updatesEvents = events;
