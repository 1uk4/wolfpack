// Types and pure state of the Pack system: the sections, the rows the views draw, and how wire answers become rows.
import type { MachineListView, PackHealthView, PresenceView, WolfListView } from "../../../shared/sdk";
import type { UpdateState } from "@wolfpack/client/runtime";
import type { Tone } from "../../../shared/ui/types";

export const SECTIONS = [
  { id: "machines", label: "Machines" },
  { id: "wolves", label: "Wolves" },
  { id: "keys", label: "Keys & devices" },
  { id: "domains", label: "Domains" },
  { id: "this-device", label: "This device" },
  { id: "health", label: "Health" },
] as const;
export type SectionId = (typeof SECTIONS)[number]["id"];

/** `?section=` of the hash address. An unknown or missing one is Machines (old links for domains and this-device land there too). */
export function sectionOf(query: URLSearchParams): SectionId {
  const raw = query.get("section");
  const s = raw === "devices" ? "keys" : raw; // Keys and devices are one view; old links to either land on it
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
  /** The machine's updater state from its workerd report. */ updateState?: UpdateState;
  /** Its bundle carries versions.json (false: source install or an older workerd). */ bundle: boolean;
  /** Wolves running a turn right now (an update's wolfd restart waits for them). */ busyWolves: number;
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
      ...(p?.entries.find((e) => e.kind === "workerd")?.updateState
        ? { updateState: p.entries.find((e) => e.kind === "workerd")!.updateState as UpdateState }
        : {}),
      bundle: !!p?.entries.find((e) => e.kind === "workerd")?.components,
      busyWolves: p?.entries.filter((e) => e.kind === "wolfd" && e.busy).length ?? 0,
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

export const isLoopback = (h: string) =>
  h === "localhost" || h === "0.0.0.0" || h === "[::1]" || h === "::1" || /^\[::ffff:(127\.|7f)/i.test(h) || /^127\./.test(h);
const isPrivate = (h: string) =>
  /^(10\.|192\.168\.|169\.254\.)/.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h) || h.endsWith(".local");

/** The hub URL the NEW machine uses (mirrors the CLI's installHubUrl: http(s) only, URL-safe characters, no loopback, plain http only on a private network). A reason when it cannot work. */
export function installHubUrl(origin: string): { url: string } | { problem: string } {
  const url = origin.trim().replace(/\/+$/, "");
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { problem: "The hub address is not a valid URL." };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { problem: "The hub address must start with http:// or https://." };
  if (isLoopback(u.hostname)) return { problem: "This address only works on this computer. Use the hub's Tailscale address." };
  if (!/^[A-Za-z0-9._:/-]+$/.test(url)) return { problem: "The hub address has characters the install line cannot carry." };
  if (u.protocol === "http:" && !isPrivate(u.hostname))
    return { problem: "Plain http on a public address would send the pairing code unencrypted. Use an https address." };
  return { url };
}

/** What the Hub address field starts with: the address the owner typed last time, else this page's origin when another machine can reach it, else empty. (No hub endpoint advertises a public URL to the browser.) */
export function guessHubAddress(saved: string | null, origin: string): string {
  if (saved && saved.trim()) return saved.trim();
  return "url" in installHubUrl(origin) ? origin : "";
}

/** The one-line install command for a new machine (same text as the CLI's `machine add`, values single-quoted). */
export function installLine(hub: string, code: string): string {
  const q = (s: string) => `'${s}'`;
  return `curl -fsSL ${q(`${hub}/v1/install`)} | sh -s -- --hub ${q(hub)} --code ${q(code)}`;
}
