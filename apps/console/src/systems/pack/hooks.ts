"use client";
// Pack's hooks: the only thing the Pack page's sections call for data. Each section loads only its own data (the Devices tab never fetches the pack).
import { useRuntime } from "../../shared/app/app";
import { useServiceMutation, useServiceQuery, type MutationShape, type QueryShape } from "../../shared/query/hooks";
import type { DeviceRow, HealthView, MachinesData, WolvesData } from "./model";
import { mutations, queries, type MachineKeyList, type WorkspaceRow } from "./service";

export type { MachineKeyList, WorkspaceRow };

function useApi() {
	return useRuntime().client.api;
}

export function useMachines(): QueryShape<MachinesData> {
	return useServiceQuery(queries.machines(useApi()));
}
export function useWolves(): QueryShape<WolvesData> {
	return useServiceQuery(queries.wolves(useApi()));
}
export function useHealth(): QueryShape<HealthView> {
	return useServiceQuery(queries.health(useApi()));
}
export function useDevices(): QueryShape<DeviceRow[]> {
	return useServiceQuery(queries.devices(useApi()));
}
/** The key names a machine has and whether each is set (never the values). `null`: no machine, nothing to ask. */
export function useMachineKeys(machine: string | null): QueryShape<MachineKeyList> {
	const api = useApi();
	return useServiceQuery(machine ? queries.machineKeys(api, machine) : null);
}

export function useWorkspaces(): QueryShape<WorkspaceRow[]> {
	return useServiceQuery(queries.workspaces(useApi()));
}
export function useCreateWorkspace() {
	return useServiceMutation(mutations.createWorkspace(useApi()));
}
export function useUpdateWorkspace() {
	return useServiceMutation(mutations.updateWorkspace(useApi()));
}
export function useDeleteWorkspace() {
	return useServiceMutation(mutations.deleteWorkspace(useApi()));
}

export function useRestartMachine() {
	return useServiceMutation(mutations.restartMachine(useApi()));
}
export function useRunUpdate() {
	return useServiceMutation(mutations.runUpdate(useApi()));
}
export function useRestartWolf() {
	return useServiceMutation(mutations.restartWolf(useApi()));
}
export function useRetireWolf() {
	return useServiceMutation(mutations.retireWolf(useApi()));
}
export function useMintPairingCode(): MutationShape<Record<string, never>, { code: string; expiresAt: string }> {
	return useServiceMutation(mutations.mintPairingCode(useApi()));
}
export function useRevokeDevice() {
	return useServiceMutation(mutations.revokeDevice(useApi()));
}
export function useSendKey() {
	return useServiceMutation(mutations.sendKey(useApi()));
}
export function useAcknowledgeKey() {
	return useServiceMutation(mutations.acknowledgeKey(useApi()));
}
