import { z } from "zod";
import { InventoryEntrySchema } from "./inventory.js";
import { PRESENCE_MAX_THREADS } from "./presence-limits.js";

export * from "./presence-limits.js";

/**
 * Presence (work-wolfpack-DIN2Jsr): one TTL store in hubd answers "what is up". Sources: workerd `report` link frames (a machine's
 * services and its wolves with their thread focus), console heartbeats (PUT /v1/presence/consoles/:id) and hubd itself.
 * Served by GET /v1/presence and announced on the event stream as `presence.changed`.
 */

/** What a thread is focused on (04-thread.md Focus): the workspace and item, `since` ms epoch. F13 fills it in. */
export const PresenceFocusSchema = z.object({ workspace: z.string().min(1).max(64), itemId: z.string().min(1).max(64).nullable(), since: z.number().int().nonnegative() });
export type PresenceFocus = z.infer<typeof PresenceFocusSchema>;
export const PresenceThreadSchema = z.object({
  id: z.string().min(1).max(64),
  focus: PresenceFocusSchema.nullable().optional(),
  /** F11 (graph thread node): counts and ids only, never content. All optional, so an older wolf still parses. Messages waiting in the wolf's submit queue, counted at wolfd's submit entry and sent with the heartbeat. */
  waiting: z.number().int().nonnegative().max(9999).optional(),
  /** The thread's current step label (a short fixed word such as "running" or "tool"), never text from the conversation. */
  step: z.string().min(1).max(32).optional(),
  /** Full id of the work item the thread is bound to. */
  task: z.string().min(1).max(64).optional(),
});
export type PresenceThread = z.infer<typeof PresenceThreadSchema>;
/** One wolf in a link `report`: whether its wolfd answered the workerd's probe, and its live threads (none when it is offline). */
export const PresenceWolfReportSchema = z.object({ name: z.string().min(1).max(64), state: z.enum(["online", "offline"]), threads: z.array(PresenceThreadSchema).max(PRESENCE_MAX_THREADS).default([]) });
export type PresenceWolfReport = z.infer<typeof PresenceWolfReportSchema>;

/** The `:id` of PUT /v1/presence/consoles/:id: 1-64 characters of letters, digits, dot, underscore or dash. */
export const ConsolePresenceIdSchema = z.string().regex(/^[A-Za-z0-9._-]{1,64}$/, "console id must be 1-64 characters of letters, digits, dot, underscore or dash");

/** PUT /v1/presence/consoles/:id: a console's heartbeat. The row is bound to the token that first wrote it. */
export const ConsolePresenceBodySchema = z.object({
  machine: z.string().min(1).max(128),
  version: z.string().min(1).max(64).optional(),
  channel: z.enum(["stable", "main"]).optional(),
  uptimeS: z.number().int().nonnegative().optional(),
  lagMs: z.number().nonnegative().optional(),
});
export type ConsolePresenceBodyIn = z.infer<typeof ConsolePresenceBodySchema>;

const Versions = z.record(z.string(), z.string());
export const PresenceMachineSchema = z.object({
  id: z.string(),
  /** The machine name the host's hello gave (several host ids can share one). */
  machine: z.string().nullable(),
  link: z.enum(["online", "offline"]),
  /** ms epoch of the last report (or of the link coming up before any report). */
  at: z.number().int().nonnegative(),
  ageS: z.number().int().nonnegative(),
  versions: Versions,
  /** The services this machine's last report listed (kept while it is offline). */
  entries: z.array(InventoryEntrySchema),
});
export const PresenceWolfSchema = z.object({ machine: z.string(), name: z.string(), state: z.enum(["online", "offline"]), threads: z.array(PresenceThreadSchema) });
export const PresenceConsoleSchema = z.object({ machine: z.string(), id: z.string(), ageS: z.number().int().nonnegative(), versions: Versions, entry: InventoryEntrySchema });
export const PresenceResponseSchema = z.object({
  machines: z.array(PresenceMachineSchema),
  wolves: z.array(PresenceWolfSchema),
  consoles: z.array(PresenceConsoleSchema),
  hub: z.object({ machine: z.string(), entry: InventoryEntrySchema }),
});
export type PresenceResponse = z.infer<typeof PresenceResponseSchema>;

/** An event-loop lag p99 at or above this many ms grades a link "degraded" (slow). */
export const PACK_HEALTH_SLOW_LAG_MS = 250;
const HealthStatus = z.enum(["ok", "degraded", "down"]);
/** GET /v1/pack/health: every link graded from the presence store. No probes: cheap, in memory. */
export const PackHealthSchema = z.object({
  status: HealthStatus,
  at: z.number().int().nonnegative(),
  hub: z.object({ status: HealthStatus, version: z.string().optional(), uptimeS: z.number().int().nonnegative().optional(), lagMs: z.number().nonnegative().optional() }),
  machines: z.array(z.object({ id: z.string(), machine: z.string().nullable(), status: HealthStatus, reason: z.enum(["offline", "slow"]).optional(), ageS: z.number().int().nonnegative() })),
  wolves: z.array(z.object({ name: z.string(), machine: z.string(), status: HealthStatus, reason: z.enum(["offline", "machine_offline"]).optional() })),
});
export type PackHealth = z.infer<typeof PackHealthSchema>;

const RANK = { ok: 0, degraded: 1, down: 2 } as const;
type Grade = keyof typeof RANK;
/** Grades a presence snapshot. Pure. An offline link is down, a service with slow lag is degraded; a wolf is down when it is offline or its machine is. */
export function gradePackHealth(p: PresenceResponse, at: number): PackHealth {
  const slow = (l?: number) => l !== undefined && l >= PACK_HEALTH_SLOW_LAG_MS;
  const hubStatus: Grade = slow(p.hub.entry.lagMs) ? "degraded" : "ok";
  const machines = p.machines.map((m) => {
    const status: Grade = m.link === "offline" ? "down" : m.entries.some((e) => slow(e.lagMs)) ? "degraded" : "ok";
    return { id: m.id, machine: m.machine, status, ...(status === "down" ? { reason: "offline" as const } : status === "degraded" ? { reason: "slow" as const } : {}), ageS: m.ageS };
  });
  const down = new Set(machines.filter((m) => m.status === "down").flatMap((m) => [m.id, ...(m.machine ? [m.machine] : [])]));
  const wolves = p.wolves.map((w) => {
    const machineDown = down.has(w.machine);
    const status: Grade = w.state === "offline" || machineDown ? "down" : "ok";
    return { name: w.name, machine: w.machine, status, ...(status === "down" ? { reason: machineDown ? ("machine_offline" as const) : ("offline" as const) } : {}) };
  });
  const all: Grade[] = [hubStatus, ...machines.map((m) => m.status), ...wolves.map((w) => w.status)];
  const status = all.reduce<Grade>((a, b) => (RANK[b] > RANK[a] ? b : a), "ok");
  const { version, uptimeS, lagMs } = p.hub.entry;
  return { status, at, hub: { status: hubStatus, ...(version ? { version } : {}), ...(uptimeS !== undefined ? { uptimeS } : {}), ...(lagMs !== undefined ? { lagMs } : {}) }, machines, wolves };
}
