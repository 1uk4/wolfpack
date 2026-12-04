// The frame's service (decision 0105): the thread list and which wolves are online, for the sidebar groups. They live in the shared query layer, not in a
// system, because the frame works with any system switched off. Both keep a device copy, so the sidebar can show the last answer while the hub is out of reach.
// Nothing here reads the route or the runtime: the api comes in as a parameter.
import type { QueryKey } from "@tanstack/react-query";
import type { AnyThreadSummary } from "@wolfpack/protocol";
import { createSdkThreadApi } from "../../systems/thread/api";
import type { Api } from "../sdk";
import type { ServiceEvents } from "./event-bridge";
import type { QueryDef } from "./hooks";

export interface FrameWolf {
	name: string;
	online: boolean;
	/** The wolf's chosen palette colour (wolf.yaml `color`), when it has one. */
	color?: string;
}

export const keys = {
	threads: (): QueryKey => ["frame", "threads"],
	presence: (): QueryKey => ["frame", "presence"],
};

export const queries = {
	/** Every thread. */
	threads: (api: Api): QueryDef<AnyThreadSummary[]> => ({ queryKey: keys.threads(), queryFn: () => createSdkThreadApi(api).listThreads(), meta: { persist: true } }),
	/** The wolves and whether each is online. */
	presence: (api: Api): QueryDef<FrameWolf[]> => ({
		queryKey: keys.presence(),
		queryFn: async ({ signal }) => (await api.wolves.list(undefined, { signal })).items.map((w) => ({
			name: w.name,
			online: w.state === "online",
			...(typeof (w as { color?: unknown }).color === "string" ? { color: (w as { color: string }).color } : {}),
		})),
		meta: { persist: true },
	}),
};

export const events: ServiceEvents = {
	topics: {
		"thread.events": { keys: () => [keys.threads()] },
		"pack.machines": { keys: () => [keys.presence()] },
	},
};
export const frameEvents = events;
