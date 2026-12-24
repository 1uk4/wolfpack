/**
 * Turns presence store changes into typed v1 events (06 §4): `machine.online` / `machine.offline`, one `wolf.state-changed` per wolf whose
 * state changed, and `presence.changed` when a subject's value (online, focus) changed. The store only says "something changed on this
 * machine"; this module keeps the last published state and emits the difference, so a repeat report with the same values emits nothing.
 * Consoles are `kind: device` subjects. All events are pack-wide (no workspace) and carry the `system` actor.
 */
import { LIVE_LOAD_EVENT_THROTTLE_MS, type EventActor, type InventoryEntry, type MachineLoad } from "@wolfpack/protocol";
import type { EventBus } from "../events/events.js";
import type { MachinePresence } from "./machine-presence.js";

const SYSTEM: EventActor = { kind: "system", id: "hub" };
const SELF: InventoryEntry = { machine: "hub", kind: "hubd", id: "hub" };

interface Focus {
  workspace: string;
  itemId: string | null;
}

export function createMachinePresenceEvents(presence: MachinePresence, bus: Pick<EventBus, "emitV1">): () => void {
  const machines = new Map<string, { online: boolean; at: number }>();
  const wolves = new Map<string, { machine: string; online: boolean }>();
  const published = new Map<string, string>(); // presence.changed subject key -> JSON of {online, focus}

  /** `present`: the subject is still in the snapshot. An offline subject that is gone is announced once and forgotten, so `published` stays bounded by what the store holds. */
  const presenceChanged = (kind: "device" | "machine" | "wolf", subject: string, online: boolean, focus: Focus | null, present = true) => {
    const key = `${kind}:${subject}`;
    const sig = JSON.stringify([online, focus]);
    if (published.get(key) === sig) return void (!online && !present && published.delete(key));
    if (published.get(key) === undefined && !online) return; // never seen and not online: nothing to announce
    published.set(key, sig);
    bus.emitV1("presence.changed", { subject, kind, online, focus }, SYSTEM);
    if (!online && !present) published.delete(key);
  };

  return () => {
    const snap = presence.snapshot(SELF);
    const seenMachines = new Set<string>();
    for (const m of snap.machines) {
      seenMachines.add(m.id);
      const online = m.link === "online";
      const prev = machines.get(m.id);
      if ((prev?.online ?? false) !== online) {
        if (online) bus.emitV1("machine.online", { machineId: m.id }, SYSTEM);
        else if (prev) bus.emitV1("machine.offline", { machineId: m.id, lastSeenAt: new Date(m.at).toISOString() }, SYSTEM); // the last report (or link-up) time
      }
      machines.set(m.id, { online, at: m.at });
      presenceChanged("machine", m.id, online, null);
    }
    for (const [id, prev] of machines) {
      if (seenMachines.has(id)) continue; // dropped after the retention window
      machines.delete(id);
      if (prev.online) bus.emitV1("machine.offline", { machineId: id, lastSeenAt: new Date(prev.at).toISOString() }, SYSTEM);
      presenceChanged("machine", id, false, null, false);
    }
    // Wolf state is only online or offline here: the store has no "not placed" wolf (a wolf with no machine is not in the snapshot at all), so `unknown` is never emitted today.
    const seenWolves = new Set<string>();
    for (const w of snap.wolves) {
      seenWolves.add(w.name);
      const online = w.state === "online";
      const prev = wolves.get(w.name);
      if ((prev?.online ?? false) !== online) {
        bus.emitV1("wolf.state-changed", { wolf: w.name, machineId: w.machine, state: online ? "online" : "offline" }, SYSTEM);
        bus.emitV1("needs-you.changed", {}, SYSTEM);
      }
      wolves.set(w.name, { machine: w.machine, online });
      const f = w.threads.find((t) => t.focus)?.focus;
      presenceChanged("wolf", w.name, online, f ? { workspace: f.workspace, itemId: f.itemId ?? null } : null);
    }
    for (const [name, prev] of wolves) {
      if (seenWolves.has(name)) continue;
      wolves.delete(name);
      if (prev.online) {
        bus.emitV1("wolf.state-changed", { wolf: name, machineId: prev.machine, state: "offline" }, SYSTEM);
        bus.emitV1("needs-you.changed", {}, SYSTEM);
      }
      presenceChanged("wolf", name, false, null, false);
    }
    const seenConsoles = new Set<string>();
    for (const c of snap.consoles) {
      const subject = `${c.machine}/${c.id}`;
      seenConsoles.add(subject);
      presenceChanged("device", subject, true, null);
    }
    for (const key of published.keys()) {
      if (key.startsWith("device:") && !seenConsoles.has(key.slice(7))) presenceChanged("device", key.slice(7), false, null, false);
    }
  };
}

/** Live load: one `presence.load` per machine per LIVE_LOAD_EVENT_THROTTLE_MS. Nothing is stored beyond the last emit time per machine; no snapshot, no presence.changed. */
export function createMachinePresenceLoadEvents(bus: Pick<EventBus, "emitV1">, now: () => number): (machine: string, load: MachineLoad) => void {
  const last = new Map<string, number>();
  return (machine, load) => {
    const t = now();
    const prev = last.get(machine);
    if (prev !== undefined && t - prev < LIVE_LOAD_EVENT_THROTTLE_MS) return;
    last.set(machine, t);
    bus.emitV1("presence.load", { machine, load, at: t }, SYSTEM);
  };
}
