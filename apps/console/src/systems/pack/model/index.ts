// Types and pure state of the Pack system: the sections, the rows the views draw, and how wire answers become rows.
import type { Tone } from "../../../shared/ui/page";

export const SECTIONS = [
	{ id: "machines", label: "Machines" },
	{ id: "wolves", label: "Wolves" },
	{ id: "devices", label: "Devices" },
	{ id: "keys", label: "Keys" },
	{ id: "health", label: "Health" },
] as const;
export type SectionId = (typeof SECTIONS)[number]["id"];

/** `?section=` of the hash address. An unknown or missing one is Machines (old links for domains and this-device land there too). */
export function sectionOf(query: URLSearchParams): SectionId {
	const s = query.get("section");
	return SECTIONS.find((x) => x.id === s)?.id ?? "machines";
}

export interface MachineRow { id: string; link: string; channel: string; roles: string[]; version: string | null; ageS: number | null }
export interface WolfRowView { name: string; machine: string; state: string; retired: boolean }
export interface DeviceRow { id: string; label: string; kind: string; self: boolean; lastUsedAt: string | null }
export interface HealthView {
	status: "ok" | "degraded" | "down";
	hub: { status: string; version?: string };
	machines: { id: string; status: string; reason?: string }[];
	wolves: { name: string; status: string; reason?: string }[];
}
/** What a snapshot keeps: the lists that need no extra call. */
export interface PackSnapshot { etag: string; machines: MachineRow[]; wolves: WolfRowView[]; health: HealthView | null }

const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);

export function machineRows(machines: Record<string, unknown>[], presence: { machines: { id: string; ageS: number; versions: Record<string, string> }[] } | null): MachineRow[] {
	return machines.map((m) => {
		const id = str(m.name, str(m.id));
		const p = presence?.machines.find((x) => x.id === id);
		const version = p ? (Object.values(p.versions)[0] ?? null) : null;
		return { id, link: str(m.link, "unknown"), channel: str(m.channel, "stable"), roles: Array.isArray(m.roles) ? m.roles.map(String) : [], version, ageS: p ? p.ageS : null };
	});
}

export function wolfRows(wolves: Record<string, unknown>[]): WolfRowView[] {
	return wolves.map((w) => ({ name: str(w.name, str(w.id)), machine: str(w.machine, str(w.host, "?")), state: str(w.state, "unknown"), retired: w.status === "retired" }));
}

export function linkTone(link: string): Tone {
	return link === "online" ? "ok" : link === "offline" ? "bad" : "idle";
}
export function healthTone(status: string): Tone {
	return status === "ok" ? "ok" : status === "degraded" ? "warn" : status === "down" ? "bad" : "idle";
}

/** An owner-only refusal and other hub errors, in plain words. */
export function refusalText(e: unknown): string {
	const code = (e as { code?: unknown } | null)?.code;
	if (code === "forbidden") return "Only the owner can do that. The hub refused it.";
	if (code === "machine_offline") return "That machine is offline, so it did not get the command.";
	if (code === "conflict" || code === "precondition_failed") return "The pack changed meanwhile. Reload and try again.";
	return e instanceof Error ? e.message : "The hub refused it.";
}

/** The link a new browser opens to pair with a minted code. */
export function pairingLink(origin: string, code: string): string {
	return `${origin}/#/pair?code=${encodeURIComponent(code)}`;
}
