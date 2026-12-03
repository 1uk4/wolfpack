"use client";
// Pack's calls, all through the SDK client (`runtime.client.api`, /v1 only). The hooks keep a device snapshot of the main lists so a dropped hub
// shows saved data with an "as of" time, and refetch on the `pack.machines` topic (and on a resync).
import { useCallback, useEffect, useRef, useState } from "react";
import { useRuntime } from "../../../shared/app/app";
import { useTopic } from "../../../shared/events";
import { machineRows, refusalText, wolfRows, type DeviceRow, type HealthView, type PackSnapshot } from "../model";

const SNAPSHOT_KEY = "pack.view";

export type Load<T> =
	| { status: "loading" }
	| { status: "error"; message: string }
	| { status: "ready"; data: T; /** Set when the data is a saved copy: the hub did not answer. */ asOf: string | null };

export function usePackApi() {
	return useRuntime().client.api;
}

/** Machines, wolves and health, with the pack etag that writes send as If-Match. Refetches on `pack.machines`. */
export function usePackData(): { load: Load<PackSnapshot>; reload: () => void } {
	const rt = useRuntime();
	const api = rt.client.api;
	const [load, setLoad] = useState<Load<PackSnapshot>>({ status: "loading" });
	const [seq] = useState(() => { let n = 0; return { next: () => ++n, cur: () => n }; });
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

	const fetchNow = useCallback(async () => {
		const mine = seq.next();
		try {
			const [machines, wolves, presence, health] = await Promise.all([api.machines.list(), api.wolves.list(), api.presence.get(), api.pack.health()]);
			if (mine !== seq.cur()) return;
			const data: PackSnapshot = {
				etag: machines.etag,
				machines: machineRows(machines.machines, presence),
				wolves: wolfRows(wolves.items as unknown as Record<string, unknown>[]),
				health: health as HealthView,
			};
			void rt.snapshots.put(SNAPSHOT_KEY, data);
			setLoad({ status: "ready", data, asOf: null });
		} catch (e) {
			if (mine !== seq.cur()) return;
			const saved = await rt.snapshots.get<PackSnapshot>(SNAPSHOT_KEY);
			if (mine !== seq.cur()) return;
			setLoad(saved ? { status: "ready", data: saved.value, asOf: saved.asOf } : { status: "error", message: refusalText(e) });
		}
	}, [api, rt.snapshots, seq]);

	useEffect(() => {
		void fetchNow();
		return () => { seq.next(); };
	}, [fetchNow, seq]);
	// A burst of machine and presence events becomes one refetch.
	const soon = useCallback(() => {
		if (timer.current) clearTimeout(timer.current);
		timer.current = setTimeout(() => void fetchNow(), 300);
	}, [fetchNow]);
	useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
	useTopic("pack.machines", soon, () => void fetchNow());
	return { load, reload: () => void fetchNow() };
}

/** Paired devices (owner and device tokens list their own pack's devices; the hub decides what a caller sees). */
export function useDevices(): { load: Load<DeviceRow[]>; reload: () => void } {
	const api = usePackApi();
	const [load, setLoad] = useState<Load<DeviceRow[]>>({ status: "loading" });
	const fetchNow = useCallback(async () => {
		try {
			const page = await api.identity.listTokens();
			setLoad({ status: "ready", asOf: null, data: page.items.map((d) => ({ id: d.id, label: d.label, kind: d.kind, self: d.self, lastUsedAt: d.lastUsedAt })) });
		} catch (e) {
			setLoad({ status: "error", message: refusalText(e) });
		}
	}, [api]);
	useEffect(() => { void fetchNow(); }, [fetchNow]);
	return { load, reload: () => void fetchNow() };
}

/** The key names a machine has and whether each is set (never the values). */
export function useMachineKeys(machine: string | null): Load<{ name: string; set: boolean }[]> {
	const api = usePackApi();
	const [load, setLoad] = useState<Load<{ name: string; set: boolean }[]>>({ status: "loading" });
	useEffect(() => {
		if (!machine) return;
		let live = true;
		setLoad({ status: "loading" });
		api.machines.keys({ path: { id: machine } }).then(
			(r) => live && setLoad({ status: "ready", data: r.keys, asOf: null }),
			(e) => live && setLoad({ status: "error", message: refusalText(e) }),
		);
		return () => { live = false; };
	}, [api, machine]);
	return load;
}

/** Runs a write and shows the hub's answer: a short note on success, the refusal in plain words on failure. Then `after` refreshes the view. */
export function useAction(after: () => void): { busy: boolean; notice: { ok: boolean; text: string } | null; run: (okText: string, fn: () => Promise<unknown>) => void } {
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
	const run = useCallback((okText: string, fn: () => Promise<unknown>) => {
		setBusy(true);
		setNotice(null);
		fn().then(
			() => { setNotice({ ok: true, text: okText }); after(); },
			(e) => setNotice({ ok: false, text: refusalText(e) }),
		).finally(() => setBusy(false));
	}, [after]);
	return { busy, notice, run };
}
