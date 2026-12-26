// The Pack keys model: what a machine reports about its keys and the plain words for a send. Pure, browser-safe: no network, no key values.
import { transportsOf, type PresenceLike } from "../../../shared/pack/wolf-transports";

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
  wolves?: { name: string; transport: "api" | "plugin" }[];
  hubMemory?: "plugin" | "api" | "none";
  pubkey?: string;
  fingerprint?: string;
  keyChanged?: boolean;
  slots: SlotPresence[];
}
export const apiWolves = (m: KeyMachine): string[] => (m.wolves ?? []).filter((w) => w.transport === "api").map((w) => w.name);
export const NO_KEYS_TEXT = "can't take keys (update its workerd)";
export const NO_FILE_TEXT = "no key file on this machine (set WORKERD_KEY_FILE for its workerd)";
export const CHANGED_TEXT = "its key changed";
/** Why a machine cannot be a sealing target; null when it can. */
export const whyNotTarget = (m: KeyMachine | undefined): string | null =>
  !m || !m.pubkey ? NO_KEYS_TEXT : !m.canSetKeys ? NO_FILE_TEXT : m.keyChanged ? CHANGED_TEXT : null;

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
  answer: { machineKey?: { publicKey: string; fingerprint: string; changed: boolean } } | null,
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
    slots: slotsOf(machine.id, presence),
  };
}

/** Per-slot key state comes from the machine's workerd presence entry; the hub's keys answer only lists the machine key. */
function slotsOf(machine: string, presence: PresenceLike | null | undefined): SlotPresence[] {
  const hosts = (presence?.machines ?? []).filter((x) => x.id === machine || x.machine === machine);
  const entry = hosts.flatMap((h) => h.entries).find((e) => e.kind === "workerd" && e.keys);
  return (entry?.keys ?? []).map((k) => ({
    slot: k.slot,
    present: k.present,
    ...(k.source ? { source: k.source } : {}),
    ...(k.masked ? { masked: k.masked } : {}),
    ...(k.shadowsEnv ? { shadowsEnv: true } : {}),
  }));
}
