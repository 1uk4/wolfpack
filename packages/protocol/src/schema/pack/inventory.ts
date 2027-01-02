import { DrainWaitSchema } from "../work/drain.js";
import { z } from "zod";
import {
  PRESENCE_CONSOLE_REPORT_EVERY_MS,
  PRESENCE_CONSOLE_TTL_MS,
  PRESENCE_MAX_CONSOLES,
  PRESENCE_WORKERD_REPORT_EVERY_MS,
  PRESENCE_WORKERD_TTL_MS,
} from "../activity/presence-limits.js";
import { PluginCatalogProviderSchema } from "../hub/models.js";

/** Stored presence written before the rename says "subscription": read it as "plugin". */
const legacyPlugin = <T extends z.ZodTypeAny>(schema: T) => z.preprocess((v) => (v === "subscription" ? "plugin" : v), schema);
import { UPDATE_AUTO, UPDATE_CHANNELS, UPDATE_STAGES, UPDATE_TARGETS } from "./update-enums.js";

/**
 * Pack inventory (work-wolfpack-ZproKxi): every service on every machine reports its version to the hub, which lists them at
 * GET /v1/presence (presence.ts). workerd reports over the link (`report` frame), consoles by heartbeat, hubd adds itself.
 */

export const INVENTORY_KINDS = ["console", "hubd", "workerd", "wolfd"] as const;
export const InventoryKindSchema = z.enum(INVENTORY_KINDS);
export type InventoryKind = z.infer<typeof InventoryKindSchema>;

/** The host updater's state for a machine card (a workerd entry's UpdateState, update-state.ts; its enums come from the same constants so the two cannot drift). Strings are capped: it rides every report. */
export const InventoryUpdateStateSchema = z.object({
  target: z.enum(UPDATE_TARGETS),
  host: z.string().max(128),
  component: z.string().max(64).optional(),
  unit: z.string().max(96).optional(),
  state: z.enum(UPDATE_STAGES),
  current: z.string().max(64).nullable(),
  latest: z.string().max(64).nullable(),
  progress: z.number().min(0).max(100).nullable(),
  lastCheck: z.string().max(64).nullable(),
  channel: z.enum(UPDATE_CHANNELS).nullable(),
  auto: z.enum(UPDATE_AUTO),
  error: z.object({ code: z.string().max(64), message: z.string().max(400), retryable: z.boolean(), quiet: z.boolean().optional() }).optional(),
  phase: z.enum(["waiting-idle", "restarting", "checking-health"]).optional(),
  pendingIdle: z.boolean().optional(),
  waitingOn: z
    .array(
      z.object({
        wolf: z.string().max(64),
        what: z.string().max(120).optional(),
        subagent: z.boolean().optional(),
        kind: DrainWaitSchema.shape.kind.optional(),
        title: z.string().max(120).optional(),
      }),
    )
    .max(3)
    .optional(),
  waitingMore: z.number().int().nonnegative().optional(),
  waitingUntil: z.string().max(64).optional(),
  blocked: z.enum(["retries", "stays"]).optional(),
  previous: z.string().max(64).nullable().optional(),
});

const Pct = z.number().min(0).max(100);
/** A machine's load at report time (work-wolfpack-3NmKPJh). CPU is all cores together over the last report interval; memory is used = total - available; disk is the volume that holds the home directory. */
export const MachineLoadSchema = z.object({
  cores: z.number().int().positive().max(4096),
  cpuPct: Pct,
  memPct: Pct,
  memUsedMb: z.number().int().nonnegative(),
  memTotalMb: z.number().int().nonnegative(),
  /** Absent when the disk could not be read. */
  diskPct: Pct.optional(),
  diskUsedGb: z.number().nonnegative().optional(),
  diskTotalGb: z.number().nonnegative().optional(),
});
export type MachineLoad = z.infer<typeof MachineLoadSchema>;

export const InventoryEntrySchema = z.object({
  machine: z.string().min(1).max(128),
  kind: InventoryKindSchema,
  id: z.string().min(1).max(64),
  /** The entry this one runs under (a wolfd's workerd host id). */
  parent: z.string().min(1).max(64).optional(),
  version: z.string().min(1).max(64).optional(),
  channel: z.enum(["stable", "main"]).optional(),
  uptimeS: z.number().int().nonnegative().optional(),
  /** Event-loop lag p99, ms. */
  lagMs: z.number().nonnegative().optional(),
  /** Measured round trip of a /healthz probe, ms (only where someone probes: workerd -> wolfd). */
  responseMs: z.number().nonnegative().optional(),
  /** A wolfd entry only: a turn is running in this wolf right now (restarting it would cut the reply off). Absent = idle or unknown. */
  busy: z.boolean().optional(),
  /** A wolfd entry only: how this wolf reaches its model ("plugin" = a provider plug-in with its own credentials; a stored "subscription" reads as "plugin"). Only "api" wolves receive the Pack's Anthropic key. Absent = not reported. */
  transport: legacyPlugin(z.enum(["api", "plugin"])).optional(),
  /** A hubd entry only: how hubd's curator and sweeps reach their model. "api" = ANTHROPIC_API_KEY is set, "plugin" = a provider plug-in serves them, "none" = neither. Derived by hubd; never the credential. */
  memoryTransport: legacyPlugin(z.enum(["plugin", "api", "none"])).optional(),
  /** A wolfd entry only: the providers its plug-ins register, with their model lists (plug-in `catalog()`), for the model picker. Absent = none, or an older wolfd. */
  providers: z.array(PluginCatalogProviderSchema).max(4).optional(),
  /** A workerd entry only: the machine's CPU, memory and disk load. Absent = not measured, or an older workerd. */
  load: MachineLoadSchema.optional(),
  /** A wolfd entry only: resident memory of the wolf's process tree (the wolfd and everything it runs), MB. Absent = not measured. */
  rssMb: z.number().int().nonnegative().optional(),
  /** A wolfd entry only: CPU of the wolf's process tree over the last report interval, % of one core (can pass 100 on several cores). */
  cpuPct: z.number().nonnegative().max(409_600).optional(),
  /** A wolfd entry only: the wolf's tokens over the last 24 hours (rolling) from its machine's usage ledger; usd = the calls that carry a cost (API spend, or the API equivalent on a subscription). Absent = no calls in the window, or not reported. */
  tokens24h: z.object({ input: z.number().int().nonnegative(), output: z.number().int().nonnegative(), usd: z.number().nonnegative().optional() }).optional(),
  /** A workerd entry only: the versions of the components this machine's bundle carries (versions.json: cli, workerd, wolfd, hubd, console). Absent = source mode or an older workerd; a missing component shows as unknown. */
  components: z.record(z.string().min(1).max(32), z.string().min(1).max(64)).optional(),
  /** A workerd entry only: this machine's updater is failed or installing (its status.json). Absent = neither, or not reported (older workerd). */
  updateState: InventoryUpdateStateSchema.optional(),
  /** Key presence per slot (workerd entries only, work-wolfpack-6EmU8pu). Never the value: only a mask. */
  keys: z
    .array(
      z.object({
        slot: z.string().min(1).max(64),
        present: z.boolean(),
        masked: z.string().max(32).optional(),
        source: z.enum(["pack", "env"]).optional(),
        shadowsEnv: z.boolean().optional(),
      }),
    )
    .max(16)
    .optional(),
});
export type InventoryEntry = z.infer<typeof InventoryEntrySchema>;

/** What the hub lists: the entry plus how long ago it was last reported. */
export type InventoryListed = InventoryEntry & { ageS: number };

export const INVENTORY_MAX_ENTRIES = 128;
export const INVENTORY_MAX_CONSOLES = PRESENCE_MAX_CONSOLES;
export const INVENTORY_REPORT_MAX_BYTES = 4096;
export const WORKERD_REPORT_EVERY_MS = PRESENCE_WORKERD_REPORT_EVERY_MS;
export const CONSOLE_REPORT_EVERY_MS = PRESENCE_CONSOLE_REPORT_EVERY_MS;
export const WORKERD_TTL_MS = PRESENCE_WORKERD_TTL_MS;
export const CONSOLE_TTL_MS = PRESENCE_CONSOLE_TTL_MS;

/** Body of the machine key ack (work-wolfpack-6EmU8pu): the fingerprint being accepted, so a key that changed again is not accepted blind. */
export const MachineKeyAckBodySchema = z.object({ fingerprint: z.string().min(1).max(128) });
