/** The hub's instance registry (GET /v1/registry/instances), typed here until the client op lands, and its grouping for the rail. */
export interface WorkspaceInstance {
  id: string;
  workspace: string;
  host: string;
  wolf: string;
  /** Absolute workspace root on that host. */
  path: string;
  manifestRef?: string;
  domain?: string;
  /** Repos and folders of the workspace; absent from an old wolfd. */
  repos?: { name: string; rel: string; kind: "git" | "folder" }[];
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

/** One entry per wolf (its first instance), for the Wolf dropdown. */
export function wolfGroups(groups: readonly MachineGroup[]): MachineGroup[] {
  return groups.map((g) => {
    const seen = new Set<string>();
    return { ...g, instances: g.instances.filter((i) => !seen.has(i.wolf) && !!seen.add(i.wolf)).sort((a, b) => a.wolf.localeCompare(b.wolf)) };
  });
}
