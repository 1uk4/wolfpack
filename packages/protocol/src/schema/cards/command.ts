/**
 * Command channel frames (additive over link protocol 1, no version bump). The hub asks a connected machine (workerd) to do one thing
 * and gets one result back:
 *   hub -> worker  cmd         {id: "c-<uuid>", kind, args, sealed?}   `sealed` is opaque to the channel (key bytes, sealed by the Keys task).
 *   worker -> hub  cmd.result  {id, ok, code?, message?, data?}
 * A worker advertises the kinds it can run in `hello.commands`; an older worker sends none and the hub answers `not_sent_unsupported`.
 * Result codes `not_sent_offline`, `not_sent_unsupported` and `timeout` are produced by the hub only (`timeout` = the outcome is unknown;
 * never retry automatically). The rest come from the worker.
 */
import { z } from "zod";
import type { ThreadModelRef } from "../commands/commands.js";
import { WolfSendArgsSchema } from "../work/send-keys.js";

export const COMMAND_KINDS = [
  "key.set",
  "key.remove",
  "wolves.restart",
  "workerd.restart",
  "logs.fetch",
  "update.run",
  "update.rollback",
  "rotate",
  "observations.flush",
  "graduation.busy",
  "graduation.promote",
  "subscription.get",
  "subscription.set",
  "key.uses",
  "loop.run",
  "loop.draft",
  "message.deliver",
  "message.decided",
  "wolf.send",
] as const;
// Decision 0033: the F3 command table names are canonical (`update.rollback`, `rotate`); `key.set`, `key.remove` and `update.run` are accepted too.
/** The components of a machine: update.run may name one (older workerds act on it; the bundle updater updates them all) and the subscription sets a mode per component. */
export const UPDATE_COMPONENTS = ["console", "hubd", "wolfd", "workerd"] as const;
/**
 * The machine's update subscription (work-wolfpack-j5cXJoQ): `/var/lib/wolfpack-subscription/subscription.json` (or WOLFPACK_SUBSCRIPTION_FILE)
 * `{schema:1, channel, mode}`, read by the machine's updater. subscription.get reads it, subscription.set writes it; both answer
 * `not_managed` on a machine without the subscription directory (no updater there).
 */
export const SUBSCRIPTION_CHANNELS = ["stable", "main"] as const;
export const SUBSCRIPTION_MODES = ["off", "button", "auto"] as const;
export type SubscriptionMode = (typeof SUBSCRIPTION_MODES)[number];
/** Per-component overrides (work-wolfpack-hJbIHlX): `{console: "auto"}`. Absent = the machine `mode`. wolfd is never auto, whatever is saved. */
export type SubscriptionComponents = Partial<Record<(typeof UPDATE_COMPONENTS)[number], SubscriptionMode>>;
/** The mode one component updates by: its override, else the machine `mode`, else button; wolfd's auto reads as button. */
export function effectiveUpdateMode(sub: { mode?: unknown; components?: unknown } | null | undefined, component: string): SubscriptionMode {
  const pick = (v: unknown): SubscriptionMode | undefined => SUBSCRIPTION_MODES.find((m) => m === v);
  const overrides = sub?.components && typeof sub.components === "object" ? (sub.components as Record<string, unknown>) : {};
  const m = pick(Object.hasOwn(overrides, component) ? overrides[component] : undefined) ?? pick(sub?.mode) ?? "button";
  return component === "wolfd" && m === "auto" ? "button" : m;
}
export interface SubscriptionData {
  channel: (typeof SUBSCRIPTION_CHANNELS)[number];
  mode: SubscriptionMode;
  /** Optional per-component overrides; older updaters ignore the field. */
  components?: SubscriptionComponents;
  /** subscription.get only: false when no file is saved yet (then the values are the updater's defaults, stable + button). */
  exists?: boolean;
}
export const CommandKindSchema = z.enum(COMMAND_KINDS);
export type CommandKind = z.infer<typeof CommandKindSchema>;

/** Hub-side timeouts per kind (ms). workerd.restart waits only for the ack that is sent before the process exits. */
export const COMMAND_TIMEOUT_MS: Record<CommandKind, number> = {
  "key.set": 20_000,
  "key.remove": 20_000,
  "wolves.restart": 15_000,
  "logs.fetch": 15_000,
  "workerd.restart": 5_000,
  /** update.run answers once the update is started, not when it finishes. */
  "update.run": 8_000,
  "update.rollback": 8_000,
  rotate: 8_000,
  /** F7-8: the wolf pushes its pending tagged observations to the hub, then answers. */
  "observations.flush": 30_000,
  /** F7-9: the hub asks the assignee's machine whether its live thread on the item is running (answer is a flag, so short). */
  "graduation.busy": 10_000,
  /** F9d: the hub tells the assignee's machine its item graduated while it was away; the wolf runs the promote pass in the background and answers at once. */
  "graduation.promote": 15_000,
  /** One small file read or atomic write on the machine. */
  "subscription.get": 8_000,
  "subscription.set": 8_000,
  /** One small atomic file write. Unsealed: carries only on/off ticks, never a key. */
  "key.uses": 8_000,
  /** Loops: the wolf starts (or refuses) one run and answers at once; the run itself reports back over POST /v1/work/:id/loop/runs/:runId/result. */
  "loop.run": 15_000,
  /** Loops: one helper model call on the wolf that drafts a loop's prompt and settings (nothing saved). */
  "loop.draft": 70_000,
  /** Wolf messages: the wolfd stores it and answers at once; delivery to the thread waits for the turn to end. */
  "message.deliver": 15_000,
  "message.decided": 15_000,
  "wolf.send": 15_000,
};

export const COMMAND_LOGS_DEFAULT_LINES = 200;
export const COMMAND_LOGS_MAX_LINES = 1000;
export const COMMAND_LOGS_MAX_BYTES = 256 * 1024;
/** Exit status workerd uses to ask its supervisor for a restart (systemd Restart=on-failure). */
export const WORKERD_RESTART_EXIT_CODE = 75;

export const CommandIdSchema = z.string().regex(/^c-[A-Za-z0-9-]{1,64}$/);

export const CommandArgsSchemas = {
  "wolves.restart": z.object({ wolf: z.string().min(1).max(64).optional() }).strict(),
  "workerd.restart": z.object({}).strict(),
  // channel set = an explicit channel switch (may go to a lower version); force = restart now even if wolves are busy. `component` is sent for older workerds only.
  "update.run": z
    .object({
      component: z.enum(UPDATE_COMPONENTS).optional(),
      clearFailed: z.boolean().optional(),
      channel: z.enum(SUBSCRIPTION_CHANNELS).optional(),
      force: z.boolean().optional(),
    })
    .strict(),
  "update.rollback": z.object({}).strict(),
  rotate: z.object({}).strict(),
  "logs.fetch": z
    .object({
      service: z
        .string()
        .regex(/^[a-z0-9][a-z0-9._@-]*$/)
        .max(64),
      lines: z.number().int().min(1).max(COMMAND_LOGS_MAX_LINES),
    })
    .strict(),
  "observations.flush": z.object({ workId: z.string().min(1).max(100), wolf: z.string().min(1).max(64) }).strict(),
  "graduation.busy": z.object({ workId: z.string().min(1).max(100), wolf: z.string().min(1).max(64) }).strict(),
  "graduation.promote": z.object({ workId: z.string().min(1).max(100), wolf: z.string().min(1).max(64) }).strict(),
  "subscription.get": z.object({}).strict(),
  "subscription.set": z
    .object({
      channel: z.enum(SUBSCRIPTION_CHANNELS),
      mode: z.enum(SUBSCRIPTION_MODES).optional(), // absent = keep the stored mode. The console always sends it (the hub forwards args as they are), so an older workerd that requires `mode` never sees it missing
      components: z.partialRecord(z.enum(UPDATE_COMPONENTS), z.enum(SUBSCRIPTION_MODES)).optional(),
    })
    .strict(),
  "key.uses": z
    .object({
      provider: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
      uses: z.record(z.string().max(32), z.boolean()),
    })
    .strict(),
  "loop.run": z
    .object({ workId: z.string().min(1).max(100), runId: z.string().min(1).max(100), wolf: z.string().min(1).max(64), whenBusy: z.enum(["parallel", "wait"]) })
    .strict(),
  "loop.draft": z
    .object({
      wolf: z.string().min(1).max(64),
      domain: z.string().min(1).max(64),
      description: z.string().min(1).max(4000),
      current: z.record(z.string(), z.unknown()).optional(),
      timezone: z.string().min(1).max(64).optional(),
    })
    .strict(),
  "message.deliver": z
    .object({ id: z.string().min(1).max(68), from: z.string().min(1).max(64), to: z.string().min(1).max(64), text: z.string().min(1).max(4000) })
    .strict(),
  "message.decided": z
    .object({
      id: z.string().min(1).max(68),
      from: z.string().min(1).max(64),
      decision: z.enum(["sent", "declined"]),
      reason: z.string().max(500).optional(),
    })
    .strict(),
  "wolf.send": WolfSendArgsSchema,
  "key.set": z.object({ slot: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/) }).strict(),
  "key.remove": z.object({ slot: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/) }).strict(),
} as const;

const AnyArgs = z.union([
  CommandArgsSchemas["logs.fetch"],
  CommandArgsSchemas["key.set"],
  CommandArgsSchemas["wolves.restart"],
  CommandArgsSchemas["workerd.restart"],
  CommandArgsSchemas["update.run"],
  CommandArgsSchemas["update.rollback"],
  CommandArgsSchemas.rotate,
  CommandArgsSchemas["observations.flush"],
  CommandArgsSchemas["graduation.busy"],
  CommandArgsSchemas["graduation.promote"],
  CommandArgsSchemas["subscription.set"],
  CommandArgsSchemas["key.uses"],
  CommandArgsSchemas["loop.run"],
  CommandArgsSchemas["loop.draft"],
  CommandArgsSchemas["message.deliver"],
  CommandArgsSchemas["message.decided"],
  CommandArgsSchemas["wolf.send"],
]);

const CmdBase = z.object({
  kind: CommandKindSchema,
  args: AnyArgs.default({}),
  /** Opaque to the channel; for key.set only. */
  sealed: z
    .string()
    .max(64 * 1024)
    .optional(),
});
const argsMatchKind = (f: { kind: CommandKind; args: unknown }) => CommandArgsSchemas[f.kind].safeParse(f.args).success;
export const LinkCmdSchema = CmdBase.extend({ t: z.literal("cmd"), id: CommandIdSchema }).refine(argsMatchKind, { message: "args do not match kind" });
/** Console -> hub body of POST /v1/machines/:hostId/commands. The hub assigns the command id. */
export const CommandRequestSchema = CmdBase.extend({ id: CommandIdSchema.optional() }).refine(argsMatchKind, { message: "args do not match kind" });

export const CommandResultCodeSchema = z.enum([
  "not_sent_offline",
  "not_sent_unsupported",
  "timeout",
  "restart_failed",
  "internal",
  "unknown_service",
  "not_found",
  "unsupported",
  "rejected_key",
  "bad_seal",
  "replay",
  "store_failed",
  "check_unreachable",
  "update_busy",
  "update_failed",
  "up_to_date",
  /** subscription.*: this machine has no subscription directory, so its updates are not managed here. */
  "not_managed",
  /** The worker refused the args (the hub validates them too; this guards a worker reached some other way). */
  "invalid_args",
]);
export type CommandResultCode = z.infer<typeof CommandResultCodeSchema>;

export const LinkCmdResultSchema = z.object({
  t: z.literal("cmd.result"),
  id: CommandIdSchema,
  ok: z.boolean(),
  code: CommandResultCodeSchema.optional(),
  message: z.string().max(2000).optional(),
  data: z.unknown().optional(),
});

/** The hub's answer: 200 when the machine ran it (ok true or false), 409 for not_sent_*, 504 for timeout. Never carries the request body. */
export const CommandResponseSchema = z.object({
  id: CommandIdSchema,
  ok: z.boolean(),
  code: CommandResultCodeSchema.optional(),
  message: z.string().max(2000).optional(),
  data: z.unknown().optional(),
});
export type CommandResponse = z.infer<typeof CommandResponseSchema>;

export interface RestartedWolf {
  wolf: string;
  wasActive: boolean;
  midReply: boolean;
}
export interface RestartData {
  restarted: RestartedWolf[];
}
export interface LogsData {
  lines: string[];
  truncated: boolean;
}

/** Reply data of `loop.run` (ok true): the wolf started the run, or says why not. */
export type LoopRunReply =
  | { status: "started"; threadId: string; model?: ThreadModelRef; fallbackFrom?: ThreadModelRef }
  | { status: "busy" }
  | { status: "already_running" }
  | { status: "unavailable"; reason: string };
