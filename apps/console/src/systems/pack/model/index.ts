// Types and pure state of the Pack system: the sections, the rows the views draw, and how wire answers become rows.
import type { MachineListView, PackHealthView, PresenceView, WolfListView } from "../../../shared/sdk";
import type { Tone } from "../../../shared/ui/types";

export const SECTIONS = [
  { id: "machines", label: "Machines" },
  { id: "wolves", label: "Wolves" },
  { id: "devices", label: "Devices" },
  { id: "keys", label: "Keys" },
  { id: "domains", label: "Domains" },
  { id: "this-device", label: "This device" },
  { id: "health", label: "Health" },
] as const;
export type SectionId = (typeof SECTIONS)[number]["id"];

/** `?section=` of the hash address. An unknown or missing one is Machines (old links for domains and this-device land there too). */
export function sectionOf(query: URLSearchParams): SectionId {
  const s = query.get("section");
  return SECTIONS.find((x) => x.id === s)?.id ?? "machines";
}

export interface MachineRow {
  id: string;
  link: string;
  channel: string;
  roles: string[];
  /** The workerd version the machine reported, when presence has it. */ workerd: string | null;
  /** Every version the machine reported: workerd, console, hubd, `wolfd/<wolf>`. */ versions: Record<string, string>;
  ageS: number | null;
}
export interface WolfRowView {
  name: string;
  machine: string;
  state: string;
  retired: boolean;
}
export interface DeviceRow {
  id: string;
  label: string;
  kind: string;
  self: boolean;
  lastUsedAt: string | null;
}
export type HealthView = PackHealthView;
export interface MachinesData {
  machines: MachineRow[];
}
/** The wolves and the pack etag that writes send as If-Match. */
export interface WolvesData {
  etag: string;
  wolves: WolfRowView[];
}

export function machineRows(machines: MachineListView["machines"], presence: PresenceView | null): MachineRow[] {
  return machines.map((m) => {
    const p = presence?.machines.find((x) => x.id === m.name || x.machine === m.name);
    return {
      id: m.name,
      link: m.link,
      channel: m.channel,
      roles: m.roles,
      workerd: p?.versions.workerd ?? null,
      versions: p?.versions ?? {},
      ageS: p ? p.ageS : null,
    };
  });
}

export function wolfRows(wolves: WolfListView["items"]): WolfRowView[] {
  return wolves.map((w) => ({ name: w.name, machine: w.machine ?? "?", state: w.state, retired: w.status === "retired" }));
}

export function linkTone(link: string): Tone {
  return link === "online" ? "ok" : link === "offline" ? "bad" : "idle";
}
/** `warnings`: undismissed watchdog kills; an ok pack with any shows warn. */
export function healthTone(status: string, warnings = 0): Tone {
  if (status === "ok" && warnings > 0) return "warn";
  return status === "ok" ? "ok" : status === "degraded" ? "warn" : status === "down" ? "bad" : "idle";
}

/** The one-line state of the pack for the pane header: "All good", "2 need attention", or who is offline when offline machines are the only problem. */
export function healthSummary(h: HealthView): string {
  const bad = [
    ...(h.hub.status === "ok" ? [] : [{ name: "Hub", offline: h.hub.status === "down" }]),
    ...h.machines.filter((m) => m.status !== "ok").map((m) => ({ name: m.machine ?? m.id, offline: m.reason === "offline" })),
    ...h.wolves.filter((w) => w.status !== "ok").map((w) => ({ name: w.name, offline: false })),
  ];
  if (bad.length === 0) return "All good";
  if (bad.every((b) => b.offline))
    return bad.length === 1 ? `${bad[0]!.name} offline` : bad.length === 2 ? `${bad[0]!.name} and ${bad[1]!.name} offline` : `${bad.length} machines offline`;
  return bad.length === 1 ? "1 needs attention" : `${bad.length} need attention`;
}

/** The link a new browser opens to pair with a minted code. */
export function pairingLink(origin: string, code: string): string {
  return `${origin}/#/pair?code=${encodeURIComponent(code)}`;
}

/** The one-line install command for a new machine (same shape as the CLI's `machine add`). */
export function installLine(hub: string, code: string): string {
  return `curl -fsSL ${hub}/v1/install | sh -s -- --hub ${hub} --code ${code}`;
}
