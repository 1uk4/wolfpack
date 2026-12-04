// Pack machine cards: the writes the cards add to the service. The machine's update channel is saved with the machine update (PATCH /v1/machines/:id).
import type { MutationDef } from "../../shared/query/hooks";
import type { Api } from "../../shared/sdk";
import { keys } from "./service";

export const machineMutations = {
	setChannel: (api: Api): MutationDef<{ machine: string; channel: "stable" | "main" }, unknown> => ({
		mutationFn: (v) => api.machines.update({ path: { id: v.machine }, body: { channel: v.channel } }),
		invalidate: () => [keys.machines()],
	}),
};
