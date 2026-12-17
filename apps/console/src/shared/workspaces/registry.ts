/** The hub's instance registry (GET /v1/registry/instances), typed here until the client op lands, and its grouping for the rail. */
export interface WorkspaceInstance {
	id: string;
	workspace: string;
	host: string;
	wolf: string;
	/** Absolute workspace root on that host. */
	path: string;
	manifestRef?: string;
	seenAt: string;
	presence: "online" | "offline";
}
export interface MachineGroup {
	host: string;
	/** Every instance of the machine is offline. */
	offline: boolean;
	instances: WorkspaceInstance[];
}

/** Machines in first-seen order, each with its instances sorted by workspace then wolf. */
export function groupByMachine(list: readonly WorkspaceInstance[]): MachineGroup[] {
	const by = new Map<string, WorkspaceInstance[]>();
	for (const i of list) by.set(i.host, [...(by.get(i.host) ?? []), i]);
	return [...by].map(([host, instances]) => ({
		host,
		offline: instances.every((i) => i.presence === "offline"),
		instances: [...instances].sort((a, b) => a.workspace.localeCompare(b.workspace) || a.wolf.localeCompare(b.wolf)),
	}));
}
