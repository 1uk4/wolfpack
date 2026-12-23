import { z } from "zod";
import { InventoryEntrySchema } from "../pack/inventory.js";
import { PRESENCE_MAX_THREADS } from "./presence-limits.js";

export * from "./presence-limits.js";

/**
 * Presence (work-wolfpack-DIN2Jsr): one TTL store in hubd answers "what is up". Sources: workerd `report` link frames (a machine's
 * services and its wolves with their thread focus), console heartbeats (PUT /v1/presence/consoles/:id) and hubd itself.
 * Served by GET /v1/presence and announced on the event stream as `presence.changed`.
 */

/** What a thread is focused on (04-thread.md Focus): the workspace and item, `since` ms epoch. F13 fills it in. */
export const PresenceFocusSchema = z.object({
  workspace: z.string().min(1).max(64),
  itemId: z.string().min(1).max(64).nullable(),
  since: z.number().int().nonnegative(),
});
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
export const PresenceWolfReportSchema = z.object({
  name: z.string().min(1).max(64),
  state: z.enum(["online", "offline"]),
  threads: z.array(PresenceThreadSchema).max(PRESENCE_MAX_THREADS).default([]),
});
export type PresenceWolfReport = z.infer<typeof PresenceWolfReportSchema>;

/** The `:id` of PUT /v1/presence/consoles/:id: 1-64 characters of letters, digits, dot, underscore or dash. */
export const ConsolePresenceIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9._-]{1,64}$/, "console id must be 1-64 characters of letters, digits, dot, underscore or dash");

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
export const PresenceWolfSchema = z.object({
  machine: z.string(),
  name: z.string(),
  state: z.enum(["online", "offline"]),
  threads: z.array(PresenceThreadSchema),
});
export const PresenceConsoleSchema = z.object({
  machine: z.string(),
  id: z.string(),
  ageS: z.number().int().nonnegative(),
  versions: Versions,
  entry: InventoryEntrySchema,
});
export const PresenceResponseSchema = z.object({
  machines: z.array(PresenceMachineSchema),
  wolves: z.array(PresenceWolfSchema),
  consoles: z.array(PresenceConsoleSchema),
  hub: z.object({ machine: z.string(), entry: InventoryEntrySchema }),
});
export type PresenceResponse = z.infer<typeof PresenceResponseSchema>;

const HealthStatus = z.enum(["ok", "degraded", "down"]);
/** GET /v1/pack/health: every link graded from the presence store. No probes: cheap, in memory. */
export const PackHealthSchema = z.object({
  status: HealthStatus,
  at: z.number().int().nonnegative(),
  hub: z.object({
    status: HealthStatus,
    version: z.string().optional(),
    uptimeS: z.number().int().nonnegative().optional(),
    lagMs: z.number().nonnegative().optional(),
  }),
  machines: z.array(
    z.object({
      id: z.string(),
      machine: z.string().nullable(),
      status: HealthStatus,
      reason: z.enum(["offline", "slow"]).optional(),
      ageS: z.number().int().nonnegative(),
    }),
  ),
  wolves: z.array(z.object({ name: z.string(), machine: z.string(), status: HealthStatus, reason: z.enum(["offline", "machine_offline"]).optional() })),
});
export type PackHealth = z.infer<typeof PackHealthSchema>;
