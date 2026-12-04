// Pack Keys over the SDK (work-wolfpack-6HekjhV, PK-07): every machine with its key names, and the sealed set / remove of one key. A key's value is never held
// here: the view seals it and `build` makes the sealed command at send time. A machine's own answer (not ok) is returned, not thrown, so the view words it per machine.
import type { QueryKey } from "@tanstack/react-query";
import type { MutationDef, QueryDef } from "../../shared/query/hooks";
import type { Api } from "../../shared/sdk";
import { keyMachineOf, type CommandResult, type KeyMachine } from "./model/keys";

type Command = Parameters<Api["machines"]["command"]>[0]["body"];
export const keyGridKey = (): QueryKey => ["pack", "key-grid"];

export const keyQueries = {
	/** Every machine with its key names. A machine whose keys cannot be read is listed as one that cannot take keys. Never kept on the device. */
	keyMachines: (api: Api): QueryDef<KeyMachine[]> => ({
		queryKey: keyGridKey(),
		queryFn: async ({ signal }) => {
			const list = await api.machines.list(undefined, { signal });
			return Promise.all(list.machines.map(async (m) => {
				const answer = await api.machines.keys({ path: { id: m.name } }, { signal }).catch((e: unknown) => { if (signal.aborted) throw e; return null; });
				return keyMachineOf({ id: m.name, link: m.link, roles: m.roles }, answer);
			}));
		},
	}),
};

export const keyMutations = {
	/** `set`: `build` makes the sealed key.set command; `remove`: key.remove for the slot. */
	sendKeyCommand: (api: Api): MutationDef<{ machine: string; build: () => Promise<Command> }, CommandResult> => ({
		mutationFn: async (v) => (await api.machines.command({ path: { id: v.machine }, body: await v.build() })) as CommandResult,
		invalidate: (_v, r) => (r.ok ? [keyGridKey()] : []),
	}),
	ackKeyChange: (api: Api): MutationDef<{ machine: string; fingerprint: string }, unknown> => ({
		mutationFn: (v) => api.machines.ackKey({ path: { id: v.machine }, body: { fingerprint: v.fingerprint } }),
		invalidate: () => [keyGridKey()],
	}),
};
