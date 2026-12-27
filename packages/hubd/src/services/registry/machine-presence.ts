import {
  PRESENCE_CONSOLE_TTL_MS,
  PRESENCE_MAX_CONSOLES,
  PRESENCE_RETAIN_MS,
  PRESENCE_WORKERD_TTL_MS,
  type ConsolePresenceBodyIn,
  type InventoryEntry,
  type PresenceResponse,
  type PresenceWolfReport,
} from "@wolfpack/protocol";
import { normaliseMachine } from "@wolfpack/client/node";
import type { Liveness } from "./live-state.js";

/**
 * The hub's presence store (work-wolfpack-DIN2Jsr): the ONE place that knows what is up. Three sources: workerd `report` link frames
 * (keyed by link host id: the machine's services, and its wolves with their threads and focus), console PUTs (keyed by machine + id,
 * bound to the token that first wrote them) and hubd's own entry (given at read time). Nothing is persisted: a restart starts empty.
 *
 * Liveness rules:
 *  - a machine is online while its link is up AND, once it has reported on this link, its last report is within the workerd TTL;
 *  - a link close, or an expired report, flips the machine offline at once but KEEPS its last report (wolves, threads, focus) so the
 *    UI can show the last focus of an offline machine; an UNLINKED row not heard from for PRESENCE_RETAIN_MS is dropped (a row whose link is up is never dropped: an old silent workerd stays online);
 *  - a wolf is online only if its machine is online and the last report said the wolf is online (the workerd probes each wolfd, so a hung
 *    wolfd reports offline). A machine that has not yet reported on its current link has its remembered wolves offline;
 *  - a machine whose report has no `wolves` (an older workerd) has every pack wolf counted online by the link alone. TODO(F18): drop that.
 * `onChange(hostId)` always gets the pack machine key (the link host id), also for console rows (mapped through the hello machine name; the name itself only when no host reported it). It fires on link up/down, a wolf or focus diff, TTL expiry (the sweep) and console row changes; the server turns it into
 * a `presence.changed` event.
 */
export interface MachinePresence {
  /** The host's link came up (online) or went down / asleep. */
  setLink(hostId: string, up: boolean): void;
  /** Live load (memory-only): replace `load` on the host's workerd entry. No touch, no onChange, not part of the change signature; ignored when the host is not fresh or has no workerd entry. */
  setLoad(hostId: string, load: NonNullable<InventoryEntry["load"]>): void;
  /** Replace what `hostId` reported. `machine` is the hello machine (overrides each entry's own). Only workerd, wolfd and console (the machine's own) entries are kept. */
  report(hostId: string, machine: string | undefined, entries: InventoryEntry[], wolves?: PresenceWolfReport[]): void;
  /** A console heartbeat. "invalid": no usable machine; "forbidden": another token owns the row; "full": too many console rows. */
  setConsole(tokenId: string, id: string, body: ConsolePresenceBodyIn): "ok" | "invalid" | "forbidden" | "full";
  machineLink(hostId: string): Liveness;
  wolfState(hostId: string | undefined, wolf: string): Liveness;
  snapshot(self: InventoryEntry): PresenceResponse;
  /** Expire what has gone stale and fire `onChange` for it. The server runs this on a timer so expiry is not only seen by reads. */
  sweep(): void;
}

interface HostRow {
  machine: string | null;
  linkUp: boolean;
  /** When the link last went down (retention counts from here, not from the last report). */
  downAt: number;
  /** Last report (or, before any report on this link, when the link came up). */
  at: number;
  /** A report arrived on the current link. */
  reported: boolean;
  entries: InventoryEntry[];
  /** undefined = the worker's report carried no wolves (older workerd). */
  wolves: PresenceWolfReport[] | undefined;
  sig: string;
}

const num = (n: number | undefined) => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : undefined);
const versionsOf = (entries: InventoryEntry[]): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const e of entries) if (e.version) out[e.kind === "wolfd" ? `wolfd/${e.id}` : e.kind] = e.version;
  return out;
};

export function createMachinePresence(now: () => number = Date.now, onChange: (machine: string) => void = () => {}): MachinePresence {
  const hosts = new Map<string, HostRow>();
  const consoles = new Map<string, { at: number; tokenId: string; entry: InventoryEntry }>();

  const fresh = (r: HostRow, t: number) => r.linkUp && (!r.reported || t - r.at <= PRESENCE_WORKERD_TTL_MS);
  const wolfOnline = (r: HostRow, name: string, t: number): boolean => {
    if (!fresh(r, t)) return false;
    if (r.wolves === undefined) return true; // older workerd: online by link alone
    if (!r.reported) return false; // reconnected, remembered wolves wait for the first report
    return r.wolves.find((w) => w.name === name)?.state === "online";
  };
  const sigOf = (r: HostRow, t: number) => JSON.stringify([fresh(r, t), r.reported, r.wolves ?? null]);
  const touch = (hostId: string, r: HostRow) => {
    const sig = sigOf(r, now());
    if (sig === r.sig) return;
    r.sig = sig;
    onChange(hostId);
  };
  const row = (hostId: string): HostRow => {
    let r = hosts.get(hostId);
    if (!r) {
      r = { machine: null, linkUp: false, downAt: now(), at: now(), reported: false, entries: [], wolves: undefined, sig: "" };
      r.sig = sigOf(r, now());
      hosts.set(hostId, r);
    }
    return r;
  };
  const hostOf = (machine: string): string => {
    for (const [id, r] of hosts) if (r.machine === machine) return id;
    return machine;
  };
  const expireConsoles = () => {
    const t = now();
    for (const [k, v] of consoles) {
      if (t - v.at > PRESENCE_CONSOLE_TTL_MS) {
        consoles.delete(k);
        onChange(hostOf(v.entry.machine));
      }
    }
  };

  return {
    setLink(hostId, up) {
      if (!up && !hosts.has(hostId)) return;
      const r = row(hostId);
      r.linkUp = up;
      if (!up) r.downAt = now();
      if (up) {
        r.reported = false;
        r.at = now();
      }
      touch(hostId, r);
    },
    setLoad(hostId, load) {
      const r = hosts.get(hostId);
      if (!r || !fresh(r, now())) return;
      const e = r.entries.find((x) => x.kind === "workerd");
      if (e) e.load = load; // memory-only: no report(), no re-sig, no event
    },
    report(hostId, machine, entries, wolves) {
      const r = row(hostId);
      // A hello without a machine (older worker) is not trusted to name one through its entries: drop them.
      const kept: InventoryEntry[] = [];
      let sawConsole = false;
      if (machine) {
        for (const e of entries) {
          if (e.kind === "workerd" || e.kind === "wolfd") kept.push({ ...e, machine });
          else if (e.kind === "console" && !sawConsole) {
            // The machine's own console, as its workerd probed it: one per report, fixed id, only the version facts (no parent, keys, busy...).
            sawConsole = true;
            const uptimeS = num(e.uptimeS);
            const lagMs = num(e.lagMs);
            kept.push({
              machine,
              kind: "console",
              id: "console",
              ...(e.version ? { version: e.version.slice(0, 64) } : {}),
              ...(e.channel ? { channel: e.channel } : {}),
              ...(uptimeS !== undefined ? { uptimeS: Math.round(uptimeS) } : {}),
              ...(lagMs !== undefined ? { lagMs } : {}),
            });
          }
        }
      }
      r.machine = machine ?? r.machine;
      r.entries = kept;
      // A wolfd that stops answering reports offline with no threads: keep each thread's last focus (04-thread.md), nothing else.
      r.wolves = wolves?.map((w) => {
        if (w.state !== "offline" || w.threads.length > 0) return w;
        const last = (r.wolves ?? [])
          .find((p) => p.name === w.name)
          ?.threads.filter((t) => t.focus)
          .map((t) => ({ id: t.id, focus: t.focus }));
        return last?.length ? { ...w, threads: last } : w;
      });
      r.reported = true;
      r.at = now();
      touch(hostId, r);
    },
    setConsole(tokenId, id, body) {
      expireConsoles();
      const machine = normaliseMachine(body.machine);
      if (!machine) return "invalid";
      const key = `${machine}\u0000${id}`;
      const cur = consoles.get(key);
      if (cur && cur.tokenId !== tokenId) return "forbidden";
      if (!cur && consoles.size >= PRESENCE_MAX_CONSOLES) return "full";
      const entry: InventoryEntry = {
        machine,
        kind: "console",
        id,
        ...(body.version ? { version: body.version } : {}),
        ...(body.channel ? { channel: body.channel } : {}),
        ...(body.uptimeS !== undefined ? { uptimeS: body.uptimeS } : {}),
        ...(body.lagMs !== undefined ? { lagMs: body.lagMs } : {}),
      };
      consoles.set(key, { at: now(), tokenId, entry });
      if (!cur) onChange(hostOf(machine));
      return "ok";
    },
    machineLink(hostId) {
      const r = hosts.get(hostId);
      return r && fresh(r, now()) ? "online" : "offline";
    },
    wolfState(hostId, wolf) {
      if (hostId === undefined) return "unknown";
      const r = hosts.get(hostId);
      if (!r) return "offline"; // the machine never reported to this hub (yet)
      return wolfOnline(r, wolf, now()) ? "online" : "offline";
    },
    snapshot(self) {
      expireConsoles();
      const t = now();
      const out: PresenceResponse = { machines: [], wolves: [], consoles: [], hub: { machine: self.machine, entry: { ...self } } };
      const own = new Set<string>(); // machines whose workerd reports their console
      for (const [id, r] of hosts) {
        out.machines.push({
          id,
          machine: r.machine,
          link: fresh(r, t) ? "online" : "offline",
          at: r.at,
          ageS: Math.round((t - r.at) / 1000),
          versions: versionsOf(r.entries),
          entries: r.entries,
        });
        for (const e of r.entries) if (e.kind === "console") own.add(e.machine);
        for (const w of r.wolves ?? [])
          out.wolves.push({ machine: id, name: w.name, state: wolfOnline(r, w.name, t) ? "online" : "offline", threads: w.threads });
      }
      // Skew: an old console still heartbeats while its machine's workerd reports the console too; the workerd's entry wins.
      for (const v of consoles.values()) {
        if (own.has(v.entry.machine)) continue;
        out.consoles.push({
          machine: v.entry.machine,
          id: v.entry.id,
          ageS: Math.round((t - v.at) / 1000),
          versions: v.entry.version ? { console: v.entry.version } : {},
          entry: v.entry,
        });
      }
      return out;
    },
    sweep() {
      const t = now();
      for (const [id, r] of hosts) {
        if (!r.linkUp && t - Math.max(r.at, r.downAt) > PRESENCE_RETAIN_MS) {
          hosts.delete(id);
          onChange(id);
          continue;
        }
        touch(id, r);
      }
      expireConsoles();
    },
  };
}
