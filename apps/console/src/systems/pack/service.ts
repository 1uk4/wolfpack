// Pack's service (decision 0105): machines, wolves, health, paired devices and a machine's key names, over the SDK's `/v1` client, and the writes of
// the Pack page. Nothing here reads the route or the runtime. The machines, wolves and health lists are kept on the device for offline reading; the
// devices list and the key names never are (tokens and secrets are not worth keeping). A key's value is never held here: the view seals it and the
// service only sends what the view hands over.
import type { QueryKey } from "@tanstack/react-query";
import type { ServiceEvents } from "../../shared/query/event-bridge";
import type { MutationDef, QueryDef } from "../../shared/query/hooks";
import { ranCommand } from "../../shared/app/command-result";
import type { Api, UpdatesView } from "../../shared/sdk";
import { machineRows, wolfRows, type DeviceRow, type HealthView, type MachinesData, type WolvesData } from "./model";

/** The key names a machine has and whether each is set (never the values). */
export type MachineKeyList = { keys: { name: string; set: boolean }[]; machineKey?: { publicKey: string; fingerprint: string; changed: boolean } };
type Command = Parameters<Api["machines"]["command"]>[0]["body"];

export const keys = {
	all: ["pack"] as const,
	machines: (): QueryKey => ["pack", "machines"],
	wolves: (): QueryKey => ["pack", "wolves"],
	health: (): QueryKey => ["pack", "health"],
	devices: (): QueryKey => ["pack", "devices"],
	workspaces: (): QueryKey => ["pack", "workspaces"],
	updates: (): QueryKey => ["pack", "updates"],
	machineKeys: (machine: string): QueryKey => ["pack", "keys", machine],
};

export interface WorkspaceRow { id: string; name: string; label?: string; description?: string }

export const queries = {
	/** The hub's updates view: what each machine runs, the newer release and the host updater stage. Reading it again makes the hub re-read the release manifest. */
	updates: (api: Api): QueryDef<UpdatesView> => ({ queryKey: keys.updates(), queryFn: ({ signal }) => api.updates.get(undefined, { signal }) }),
	/** The hub's workspaces (the old domains). */
	workspaces: (api: Api): QueryDef<WorkspaceRow[]> => ({
		queryKey: keys.workspaces(),
		queryFn: async ({ signal }) => (await api.workspaces.list(undefined, { signal })).items.map((w) => ({ id: w.id, name: w.name, ...(w.label ? { label: w.label } : {}), ...(w.description ? { description: w.description } : {}) })),
	}),
	/** Machines with their live link, and presence for the workerd version (presence is secondary: a hub without it still lists machines). */
	machines: (api: Api): QueryDef<MachinesData> => ({
		queryKey: keys.machines(),
		queryFn: async ({ signal }) => {
			const [machines, presence] = await Promise.all([api.machines.list(undefined, { signal }), api.presence.get(undefined, { signal }).catch((e: unknown) => { if (signal.aborted) throw e; return null; })]);
			return { machines: machineRows(machines.machines, presence) };
		},
		meta: { persist: true },
	}),
	/** Wolves, with the pack etag (from the machine list) that retire sends as If-Match. */
	wolves: (api: Api): QueryDef<WolvesData> => ({
		queryKey: keys.wolves(),
		queryFn: async ({ signal }) => {
			const [wolves, machines] = await Promise.all([api.wolves.list(undefined, { signal }), api.machines.list(undefined, { signal })]);
			return { etag: machines.etag, wolves: wolfRows(wolves.items) };
		},
		meta: { persist: true },
	}),
	health: (api: Api): QueryDef<HealthView> => ({ queryKey: keys.health(), queryFn: ({ signal }) => api.pack.health(undefined, { signal }), meta: { persist: true } }),
	/** Paired devices (the hub decides what a caller sees). Never kept on the device. */
	devices: (api: Api): QueryDef<DeviceRow[]> => ({
		queryKey: keys.devices(),
		queryFn: async ({ signal }) => {
			const page = await api.identity.listTokens(undefined, { signal });
			return page.items.map((d) => ({ id: d.id, label: d.label, kind: d.kind, self: d.self, lastUsedAt: d.lastUsedAt ?? null }));
		},
	}),
	/** The key names of one machine and whether each is set. Never kept on the device. */
	machineKeys: (api: Api, machine: string): QueryDef<MachineKeyList> => ({
		queryKey: keys.machineKeys(machine),
		queryFn: async ({ signal }) => {
			const r = await api.machines.keys({ path: { id: machine } }, { signal });
			return { keys: r.keys, ...(r.machineKey ? { machineKey: r.machineKey } : {}) };
		},
	}),
};

export const mutations = {
	createWorkspace: (api: Api): MutationDef<{ name: string; label?: string; description?: string }, unknown> => ({
		mutationFn: (v) => api.workspaces.create({ body: v }),
		invalidate: () => [keys.workspaces()],
	}),
	updateWorkspace: (api: Api): MutationDef<{ id: string; label?: string; description?: string }, unknown> => ({
		mutationFn: (v) => api.workspaces.update({ path: { id: v.id }, body: { settings: { ...(v.label !== undefined ? { label: v.label } : {}), ...(v.description !== undefined ? { description: v.description } : {}) } } }),
		invalidate: () => [keys.workspaces()],
	}),
	/** 409 while a wolf subscribes: the hub's message reaches the owner as it is. */
	deleteWorkspace: (api: Api): MutationDef<{ id: string }, unknown> => ({
		mutationFn: (v) => api.workspaces.delete({ path: { id: v.id } }),
		invalidate: () => [keys.workspaces()],
	}),
	/** Restart workerd on a machine. A machine that did not run the command throws in plain words (`ranCommand`). */
	restartMachine: (api: Api): MutationDef<{ machine: string }, unknown> => ({
		mutationFn: (v) => ranCommand(api.machines.command({ path: { id: v.machine }, body: { kind: "workerd.restart" } })),
		invalidate: () => [keys.machines(), keys.health(), keys.updates()],
	}),
	/** Starts an update of one component (`update.run`) on a machine. The hub's answer for a machine that did not run it throws in plain words. */
	runUpdate: (api: Api): MutationDef<{ machine: string; component: string }, unknown> => ({
		mutationFn: (v) => ranCommand(api.machines.command({ path: { id: v.machine }, body: { kind: "update.run", args: { component: v.component } } as Command })),
		invalidate: () => [keys.machines(), keys.health(), keys.updates()],
	}),
	/** Retry a failed update: `update.run` with `clearFailed`, which clears the held failure on the machine and tries again. */
	retryUpdate: (api: Api): MutationDef<{ machine: string; component: string }, unknown> => ({
		mutationFn: (v) => ranCommand(api.machines.command({ path: { id: v.machine }, body: { kind: "update.run", args: { component: v.component, clearFailed: true } } as Command })),
		invalidate: () => [keys.machines(), keys.health(), keys.updates()],
	}),
	restartWolf: (api: Api): MutationDef<{ name: string }, unknown> => ({
		mutationFn: (v) => api.wolves.restart({ path: { name: v.name } }),
		invalidate: () => [keys.wolves(), keys.health()],
	}),
	/** Retire a wolf; `etag` is the pack etag the list loaded. A retire changes the pack revision, so the machines are read again too. */
	retireWolf: (api: Api): MutationDef<{ name: string; etag: string }, unknown> => ({
		mutationFn: (v) => api.wolves.retire({ path: { name: v.name } }, { ifMatch: v.etag }),
		invalidate: () => [keys.wolves(), keys.machines(), keys.health()],
		invalidateOnError: (_v, e) => (e.code === "precondition_failed" || e.code === "conflict" ? [keys.wolves(), keys.machines()] : []),
	}),
	mintPairingCode: (api: Api): MutationDef<Record<string, never>, { code: string; expiresAt: string }> => ({
		mutationFn: () => api.identity.mintPairingCode({ body: {} }),
	}),
	revokeDevice: (api: Api): MutationDef<{ id: string }, unknown> => ({
		mutationFn: (v) => api.identity.revokeToken({ path: { id: v.id } }),
		invalidate: () => [keys.devices()],
	}),
	/** Sends a key to a machine. `build` makes the sealed command at send time, so the key is never held in a hook or a cache; a failure of the seal is a failure like any other. */
	sendKey: (api: Api): MutationDef<{ machine: string; build: () => Promise<Command> }, unknown> => ({
		mutationFn: async (v) => ranCommand(api.machines.command({ path: { id: v.machine }, body: await v.build() })),
		invalidate: (v) => [keys.machineKeys(v.machine)],
	}),
	acknowledgeKey: (api: Api): MutationDef<{ machine: string; fingerprint: string }, unknown> => ({
		mutationFn: (v) => api.machines.ackKey({ path: { id: v.machine }, body: { fingerprint: v.fingerprint } }),
		invalidate: (v) => [keys.machineKeys(v.machine)],
	}),
};

/** `pack.machines` (the hub emits it when a machine, a wolf or the pack changes) reads the three lists again. Devices and key names change only by the owner's own writes. */
export const events: ServiceEvents = {
	topics: { "pack.machines": { keys: () => [keys.machines(), keys.wolves(), keys.health()] } },
};
export const packEvents = events;
