// The Pack Keys grid model (work-wolfpack-6HekjhV, PK-07). Pure, browser-safe: no network, no key values.
// One row per provider, one column per machine, grouped under Chat, Dictation and Memory. Only providers in use are shown; the rest are offered by "+ Add a provider key".
import { transportsOf, type PresenceLike } from "../../../shared/pack/wolf-transports";
import { CAPABILITIES, providersByCapability, type Capability } from "@wolfpack/client/browser";

export interface SlotPresence {
  slot: string;
  present: boolean;
  masked?: string;
  source?: "pack" | "env";
  shadowsEnv?: boolean;
}
export interface KeyMachine {
  hostId: string;
  machine: string;
  online: boolean;
  /** The machine can take sealed keys (the hub holds its public key). */
  canSetKeys: boolean;
  servesConsole?: boolean;
  midReply?: string[];
  wolves?: { name: string; transport: "api" | "subscription" }[];
  hubMemory?: "subscription" | "api" | "none";
  pubkey?: string;
  fingerprint?: string;
  keyChanged?: boolean;
  slots: SlotPresence[];
}
export type CellState = "none" | "pack" | "env" | "shadowed" | "unknown" | "subscription";
export interface Cell {
  hostId: string;
  state: CellState;
  masked?: string;
  note?: string;
  missing: boolean;
}
export interface GridRow {
  providerId: string;
  name: string;
  slot: string;
  cells: Cell[];
}
export interface GridGroup {
  capability: Capability;
  label: string;
  rows: GridRow[];
}

const CAPABILITY_LABEL: Record<Capability, string> = { chat: "Chat", dictation: "Dictation", memory: "Memory" };

export const apiWolves = (m: KeyMachine): string[] => (m.wolves ?? []).filter((w) => w.transport === "api").map((w) => w.name);
const allSubscription = (m: KeyMachine): boolean => !!m.wolves && m.wolves.length > 0 && m.wolves.every((w) => w.transport === "subscription");

export function cellOf(m: KeyMachine, slot: string, needed: boolean, capability?: Capability): Cell {
  if (!m.canSetKeys || !m.online) return { hostId: m.hostId, state: "unknown", missing: false };
  if (capability === "chat" && slot === "anthropic" && allSubscription(m)) return { hostId: m.hostId, state: "subscription", missing: false };
  if (capability === "memory" && slot === "anthropic" && allSubscription(m)) {
    if (m.hubMemory === undefined || m.hubMemory === "subscription") return { hostId: m.hostId, state: "subscription", missing: false };
    if (m.hubMemory === "none") return { hostId: m.hostId, state: "none", missing: needed };
  }
  const s = m.slots.find((x) => x.slot === slot);
  if (!s || !s.present) return { hostId: m.hostId, state: "none", missing: needed };
  if (s.source === "pack" && s.shadowsEnv)
    return {
      hostId: m.hostId,
      state: "shadowed",
      ...(s.masked ? { masked: s.masked } : {}),
      note: "The Pack's key is used; this machine's environment also sets one.",
      missing: false,
    };
  return { hostId: m.hostId, state: s.source === "env" ? "env" : "pack", ...(s.masked ? { masked: s.masked } : {}), missing: false };
}

const neededOn = (cap: Capability, m: KeyMachine): boolean => (cap === "dictation" ? !!m.servesConsole : true);
export interface GridOptions {
  singleMac?: boolean;
}
const capabilitiesFor = (opts?: GridOptions): readonly Capability[] => (opts?.singleMac ? CAPABILITIES.filter((c) => c !== "dictation") : CAPABILITIES);

export function buildGrid(machines: readonly KeyMachine[], opts?: GridOptions): GridGroup[] {
  const hasAny = (slot: string) => machines.some((m) => m.slots.some((s) => s.slot === slot && s.present));
  return capabilitiesFor(opts)
    .map((cap) => ({
      capability: cap,
      label: CAPABILITY_LABEL[cap],
      rows: providersByCapability(cap)
        .flatMap((p) => p.slots.map((s) => ({ p, slot: s.id })))
        .filter(({ slot }) => hasAny(slot) || (cap !== "dictation" && machines.length > 0) || machines.some((m) => neededOn(cap, m)))
        .map(({ p, slot }) => ({ providerId: p.id, name: p.name, slot, cells: machines.map((m) => cellOf(m, slot, neededOn(cap, m), cap)) })),
    }))
    .filter((g) => g.rows.length > 0);
}

export function pickerOptions(
  grid: readonly GridGroup[],
  opts?: GridOptions,
): { capability: Capability; label: string; providers: { id: string; name: string; slot: string }[] }[] {
  const shown = new Set(grid.flatMap((g) => g.rows.map((r) => r.slot)));
  return capabilitiesFor(opts)
    .map((cap) => ({
      capability: cap,
      label: CAPABILITY_LABEL[cap],
      providers: providersByCapability(cap).flatMap((p) => p.slots.filter((s) => !shown.has(s.id)).map((s) => ({ id: p.id, name: p.name, slot: s.id }))),
    }))
    .filter((g) => g.providers.length > 0);
}

export const NO_KEYS_TEXT = "can't take keys (update its workerd)";
export const NO_FILE_TEXT = "no key file on this machine (set WORKERD_KEY_FILE for its workerd)";
export const CHANGED_TEXT = "its key changed";
/** Why a machine cannot be a sealing target; null when it can. */
export const whyNotTarget = (m: KeyMachine | undefined): string | null =>
  !m || !m.pubkey ? NO_KEYS_TEXT : !m.canSetKeys ? NO_FILE_TEXT : m.keyChanged ? CHANGED_TEXT : null;

export const cellText = (c: Cell): string =>
  c.state === "unknown"
    ? "—"
    : c.state === "subscription"
      ? "Claude subscription"
      : c.state === "none"
        ? c.missing
          ? "Needs a key"
          : "—"
        : `${c.masked ?? "set"} · ${c.state === "env" ? "environment" : "Pack"}${c.state === "shadowed" ? " (overrides environment)" : ""}`;

export interface CommandResult {
  id: string;
  ok: boolean;
  code?: string;
  message?: string;
  data?: unknown;
}
/** Plain words for one machine's result. A timeout means the outcome is unknown: never resent automatically. */
export function outcomeText(r: CommandResult, slot?: string): { tone: "ok" | "bad" | "unknown"; text: string } {
  if (r.ok) {
    const restarted = (r.data as { restarted?: { wolf: string; midReply: boolean }[] } | undefined)?.restarted ?? [];
    const names = restarted.map((w) => (w.midReply ? `${w.wolf} (was mid-reply)` : w.wolf));
    return {
      tone: "ok",
      text: names.length
        ? `Saved. Restarted ${names.join(", ")}.`
        : slot === "anthropic"
          ? "Saved. No wolf on this machine uses it; the hub's memory picks it up after the hub restarts."
          : "Saved.",
    };
  }
  if (r.code === "timeout") return { tone: "unknown", text: "No answer in time. The key may or may not have been saved." };
  if (r.code === "rejected_key") return { tone: "bad", text: `The provider rejected this key: ${r.message ?? "no reason given"}. The old key is kept.` };
  if (r.code === "replay") return { tone: "bad", text: r.message ?? "Refused as a replay." };
  if (r.code === "bad_seal") return { tone: "bad", text: "The machine could not open the sealed key. Reload and try again." };
  if (r.code?.startsWith("not_sent")) return { tone: "bad", text: `Not sent: ${r.message ?? "the machine is not reachable"}.` };
  return { tone: "bad", text: r.message ?? "That did not work." };
}

/** One machine of the grid from the hub's machine row and its key answer (names and whether each is set; masks are not on the v1 wire yet; wolf transports come from presence). */
export function keyMachineOf(
  machine: { id: string; link: string; roles: string[] },
  answer: { keys: { name: string; set: boolean }[]; machineKey?: { publicKey: string; fingerprint: string; changed: boolean } } | null,
  presence?: PresenceLike | null,
): KeyMachine {
  return {
    hostId: machine.id,
    machine: machine.id,
    online: machine.link === "online",
    canSetKeys: !!answer?.machineKey,
    servesConsole: machine.roles.includes("console"),
    ...transportsOf(machine.id, presence),
    ...(answer?.machineKey ? { pubkey: answer.machineKey.publicKey, fingerprint: answer.machineKey.fingerprint, keyChanged: answer.machineKey.changed } : {}),
    slots: (answer?.keys ?? []).map((k) => ({ slot: k.name, present: k.set, ...(k.set ? { source: "pack" as const } : {}) })),
  };
}
