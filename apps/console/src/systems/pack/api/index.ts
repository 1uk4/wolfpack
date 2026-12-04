"use client";
// Pack's calls, all through the SDK client (`runtime.client.api`, /v1 only). Each section loads only its own data (the Devices tab never
// fetches the pack). The lists keep a device snapshot (see useLoad) and refetch on the `pack.machines` topic and on a resync.
import { useRuntime } from "../../../shared/app/app";
import { useLoad, type Load } from "../../../shared/app/use-load";
import type { Api } from "../../../shared/sdk";
import { machineRows, wolfRows, type DeviceRow, type HealthView, type MachinesData, type WolvesData } from "../model";

export function usePackApi(): Api {
	return useRuntime().client.api;
}

/** Machines with their live link, and presence for the workerd version (presence is secondary: a hub without it still lists machines). */
export function useMachines(): { load: Load<MachinesData>; reload: () => void } {
	const api = usePackApi();
	return useLoad("pack.machines", async () => {
		const [machines, presence] = await Promise.all([api.machines.list(), api.presence.get().catch(() => null)]);
		return { machines: machineRows(machines.machines, presence) };
	}, { topic: "pack.machines" });
}

/** Wolves, with the pack etag (from the machine list) that retire sends as If-Match. */
export function useWolves(): { load: Load<WolvesData>; reload: () => void } {
	const api = usePackApi();
	return useLoad("pack.wolves", async () => {
		const [wolves, machines] = await Promise.all([api.wolves.list(), api.machines.list()]);
		return { etag: machines.etag, wolves: wolfRows(wolves.items) };
	}, { topic: "pack.machines" });
}

export function useHealth(): { load: Load<HealthView>; reload: () => void } {
	const api = usePackApi();
	return useLoad("pack.health", () => api.pack.health(), { topic: "pack.machines" });
}

/** Paired devices (the hub decides what a caller sees). Not saved on the device: a token list is not worth keeping offline. */
export function useDevices(): { load: Load<DeviceRow[]>; reload: () => void } {
	const api = usePackApi();
	return useLoad("pack.devices", async () => {
		const page = await api.identity.listTokens();
		return page.items.map((d) => ({ id: d.id, label: d.label, kind: d.kind, self: d.self, lastUsedAt: d.lastUsedAt ?? null }));
	}, { snapshot: false });
}

/** The key names a machine has and whether each is set (never the values). Idle with no machine. */
export type MachineKeyList = { keys: { name: string; set: boolean }[]; machineKey?: { publicKey: string; fingerprint: string; changed: boolean } };
export function useMachineKeys(machine: string | null): { load: Load<MachineKeyList>; reload: () => void } {
	const api = usePackApi();
	return useLoad(machine ? `pack.keys.${machine}` : null, async () => { const r = await api.machines.keys({ path: { id: machine ?? "" } }); return { keys: r.keys, ...(r.machineKey ? { machineKey: r.machineKey } : {}) }; }, { snapshot: false });
}
