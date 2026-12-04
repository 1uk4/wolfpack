"use client";
// Hooks of the Pack Keys section: the grid's machines and the sealed send / ack writes.
import { useRuntime } from "../../shared/app/app";
import { useServiceMutation, useServiceQuery, type QueryShape } from "../../shared/query/hooks";
import type { KeyMachine } from "./model/keys";
import { keyMutations, keyQueries } from "./service-keys";

export function useKeyMachines(): QueryShape<KeyMachine[]> {
	return useServiceQuery(keyQueries.keyMachines(useRuntime().client.api));
}
export function useSendKeyCommand() {
	return useServiceMutation(keyMutations.sendKeyCommand(useRuntime().client.api));
}
export function useAckKeyChange() {
	return useServiceMutation(keyMutations.ackKeyChange(useRuntime().client.api));
}
