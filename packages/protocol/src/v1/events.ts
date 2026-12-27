/**
 * The typed /v1 event envelope (design 06 §4) and the `types` / `workspace` filters of `GET /v1/events`.
 * Additive: the hub still emits `work.changed` until F4/F18.
 *
 * Payload (`data`) shapes are owned by F1c. The ones here are deliberately minimal but strict (no passthrough):
 * ids and the one or two fields a consumer needs to decide what to refetch. F1c may widen them.
 */
import { z } from "zod";
import { PackGraphNodeKindSchema } from "../graph/schema.js";
import { MachineLoadSchema } from "../schema/pack/inventory.js";
import { LoopRunSchema } from "../schema/work/loop-run.js";
import { WolfMessageStatusSchema } from "../schema/work/wolf-messages.js";

const Id = z.string().min(1);

/** Who caused the event. `system` is for hub-originated events (timers, curator). */
/** Every request is about a work item, except a `message` request. */
const hasItemUnlessMessage = (p: { itemId?: unknown; kind: string }): boolean => p.kind === "message" || p.itemId !== undefined;

export const EventActorSchema = z.object({ kind: z.enum(["owner", "device", "wolf", "machine", "system"]), id: Id }).strict();
export type EventActor = z.infer<typeof EventActorSchema>;

/** type -> data schema. The single source: the group list, the type list and the union all derive from it. */
const DATA = {
  // work
  "work.created": z.object({ itemId: Id, revision: Id }).strict(),
  "work.updated": z.object({ itemId: Id, revision: Id }).strict(),
  "work.stage-changed": z.object({ itemId: Id, from: Id, to: Id }).strict(),
  "work.assigned": z.object({ itemId: Id, assignee: Id.nullable() }).strict(),
  "work.record-appended": z.object({ itemId: Id, entryId: Id }).strict(),
  // F7-7 (decision 0069): `previewId` names the stored preview the request carries (today the request id; F7-9 makes it the job id).
  "work.graduation-requested": z.object({ itemId: Id, requestId: Id, previewId: Id }).strict(),
  // `date` is the UTC day, `contributionIds` the den topic ids sent to the curator inbox (empty for a resumed half-finished graduation).
  // work-wolfpack-7RBM8p3: a graduation preview job finished (`preview_ready`) or failed (`error`). Refetch GET /v1/work/:id/graduation instead of polling. `workspace` is the item's domain.
  "work.graduation-updated": z.object({ itemId: Id, status: z.enum(["preview_ready", "error"]) }).strict(),
  "work.graduated": z.object({ itemId: Id, date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), contributionIds: z.array(Id) }).strict(),
  // F9d (decision 0087): the item moved into a done stage (shipped or live) from a stage that was not done. A later console card ("promote related topics?", 08 §6) reads it; nothing acts on it. Emitted next to `work.stage-changed`.
  "work.done": z.object({ itemId: Id, stage: Id }).strict(),
  "work.archived": z.object({ itemId: Id }).strict(),
  "work.deleted": z.object({ itemId: Id }).strict(),
  // loops: a run of a loop item started, is waiting (busy/offline) or finished. `workspace` is the item's domain.
  "loop.run.started": z.object({ workId: Id, run: LoopRunSchema }).strict(),
  "loop.run.waiting": z.object({ workId: Id, run: LoopRunSchema }).strict(),
  "loop.run.finished": z.object({ workId: Id, run: LoopRunSchema }).strict(),
  // request
  // A `message` request has no work item, so no `itemId`.
  // F7-7: `itemId` and `kind` (graduate | archive | reassign | conflict) let a consumer route without a refetch (the wolf-side graduation hook).
  "request.created": z.object({ requestId: Id, itemId: Id.optional(), kind: Id }).strict().refine(hasItemUnlessMessage, { message: "itemId is required" }),
  "request.decided": z
    .object({ requestId: Id, itemId: Id.optional(), kind: Id, decision: z.enum(["approved", "rejected"]) })
    .strict()
    .refine(hasItemUnlessMessage, { message: "itemId is required" }),
  // thread. `work.bound` / `work.unbound` are gone: focus lives on the thread. itemId is null when focus is cleared.
  // Something on the thread changed (a turn started or ended, a message was stored, status or card changed, it closed). Content-light and coalesced per thread: refetch what shows it.
  "thread.changed": z.object({ wolf: Id, threadId: Id, kind: z.enum(["status", "turn", "message", "closed", "updated"]) }).strict(),
  "thread.opened": z.object({ threadId: Id, wolf: Id }).strict(),
  "thread.focus-changed": z.object({ threadId: Id, workspace: Id, itemId: Id.nullable() }).strict(),
  "thread.closed": z.object({ threadId: Id }).strict(), // 08 flush; new in F13
  "thread.card-raised": z.object({ threadId: Id, cardId: Id }).strict(),
  "thread.card-answered": z.object({ threadId: Id, cardId: Id }).strict(),
  // A child (subagent) of `threadId` was spawned or finished (resumed children spawn again). Refetch GET /v1/threads/:id/children. Mid-run step and token changes do not fire it.
  "thread.child-updated": z.object({ threadId: Id, childId: Id, change: z.enum(["spawned", "finished"]) }).strict(),
  // presence
  // Pack-wide (no workspace). `focus` is what the subject is looking at, null when nothing or not applicable.
  "presence.changed": z
    .object({
      subject: Id,
      kind: z.enum(["device", "machine", "wolf"]),
      online: z.boolean(),
      focus: z.object({ workspace: Id, itemId: Id.nullable() }).strict().nullable(),
    })
    .strict(),
  // Live machine load while a console watches (work-wolfpack-8EwE4eg). `at` is the hub receive time (ms).
  "presence.load": z.object({ machine: z.string().min(1).max(128), load: MachineLoadSchema, at: z.number().int().nonnegative() }).strict(),
  // pack and machines (pack-wide, no workspace). `previous` is null for the first revision.
  "pack.revision": z.object({ revision: z.number().int().nonnegative(), previous: z.number().int().nonnegative().nullable() }).strict(),
  "machine.online": z.object({ machineId: Id }).strict(),
  "machine.offline": z.object({ machineId: Id, lastSeenAt: z.string().datetime({ offset: true }).nullable() }).strict(),
  "wolf.state-changed": z.object({ wolf: Id, machineId: Id.nullable(), state: z.enum(["online", "offline", "unknown"]) }).strict(),
  // A pack-wide skill was written or deleted (tombstoned). Content-light: consumers refetch.
  "pack.skills-changed": z.object({ id: Id, revision: z.number().int().nonnegative(), deleted: z.boolean() }).strict(),
  // workspace
  // 01 Sync: a shape push was accepted. `previous` is null for the first revision. Content-light: consumers refetch the shape.
  "workspace.shape-changed": z
    .object({ workspace: Id, revision: z.number().int().nonnegative(), previous: z.number().int().nonnegative().nullable() })
    .strict(),
  // 0119: a workspace instructions/standard doc was written or deleted (tombstoned). Content-light: consumers refetch.
  "workspace.instructions-changed": z.object({ workspace: Id, name: Id, revision: z.number().int().nonnegative(), deleted: z.boolean() }).strict(),
  // kb
  "kb.committed": z.object({ domain: Id, commit: Id }).strict(),
  "kb.curated": z.object({ domain: Id }).strict(),
  // An owner management action on one entry (09 §11): the same facts as the ledger's `entry_managed` line. `reason` stays in the ledger and the commit list.
  "kb.entry-managed": z
    .object({ domain: Id, entryId: Id, action: z.enum(["retire", "move", "delete", "restore"]), actor: Id, revision: Id.optional() })
    .strict(),
  // update
  "update.state-changed": z.object({ state: Id }).strict(),
  // usage
  // 10-usage §6: a soft budget warns at 80% and 100% of the wolf's perDay (notional USD); `day` is the UTC calendar day.
  "usage.budget-warning": z
    .object({
      wolf: Id,
      mode: z.enum(["soft", "hard"]),
      percent: z.union([z.literal(80), z.literal(100)]),
      perDay: z.number().nonnegative(),
      spentUsd: z.number().nonnegative(),
      day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    })
    .strict(),
  // 10-usage §7: a daily summary was accepted by POST /v1/usage. Content-light: counts only, no rows or costs.
  "usage.summary": z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), machine: Id, wolf: Id.optional(), rows: z.number().int().nonnegative() }).strict(),
  // activity (F11, 12-activity). One persisted activity record was appended. Content-light: id and verb; read the row from GET /v1/activity/history.
  "activity.recorded": z.object({ recordId: Id, verb: Id, workspace: Id.optional() }).strict(),
  // graph (F11, 11-graph). Structure changed for these node kinds: refetch GET /v1/graph. Live fields travel on pack.activity and presence.
  "graph.changed": z.object({ kinds: z.array(PackGraphNodeKindSchema).min(1), revision: z.number().int().nonnegative().optional() }).strict(),
  // needs-you (decision 0072): something that waits for the owner changed. Payload-less on purpose: refetch GET /v1/needs-you.
  "needs-you.changed": z.object({}).strict(),
  // A wolf-to-wolf message was posted, promoted, decided or delivered (pack-wide). Ids and status only, never the text: refetch GET /v1/messages. Owner and device scopes only.
  "message.changed": z.object({ messageId: Id, status: WolfMessageStatusSchema }).strict(),
  // stream
  "stream.resync": z.object({ reason: z.string().optional() }).strict(),
} as const;

export type V1EventType = keyof typeof DATA;
export const V1_EVENT_TYPES = Object.keys(DATA) as V1EventType[];
export const V1_EVENT_GROUPS: string[] = [...new Set(V1_EVENT_TYPES.map((t) => t.split(".")[0]!))];

function envelope<T extends V1EventType>(type: T) {
  return z
    .object({
      id: Id,
      type: z.literal(type),
      at: z.string().datetime({ offset: true }),
      workspace: Id.optional(),
      actor: EventActorSchema,
      data: DATA[type],
    })
    .strict();
}

/** One strict envelope schema per event type. */
export const V1_EVENT_SCHEMAS = Object.fromEntries(V1_EVENT_TYPES.map((t) => [t, envelope(t)])) as unknown as {
  [T in V1EventType]: ReturnType<typeof envelope<T>>;
};

const all = V1_EVENT_TYPES.map((t) => V1_EVENT_SCHEMAS[t]) as unknown as [
  ReturnType<typeof envelope<"work.created">>,
  ...ReturnType<typeof envelope<"work.created">>[],
];
export const V1EventSchema = z.discriminatedUnion("type", all);
export type V1Event = {
  [T in V1EventType]: z.infer<(typeof V1_EVENT_SCHEMAS)[T]>;
}[V1EventType];

/**
 * Query of `GET /v1/events`. `types` is a comma list of exact types (`work.created`) or group wildcards (`work.*`).
 * Absent means all types the token may see.
 */
export const EventsQuerySchema = z
  .object({
    types: z
      .string()
      .min(1)
      .transform((s) =>
        s
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean),
      )
      .pipe(
        z.array(
          z.string().refine((t) => (V1_EVENT_TYPES as string[]).includes(t) || (t.endsWith(".*") && V1_EVENT_GROUPS.includes(t.slice(0, -2))), {
            message: "unknown event type",
          }),
        ),
      )
      .optional(),
    workspace: Id.optional(),
    /** `1` asks the hub to also send `pack.activity` frames (console and browser tokens only; hubd reads it straight off the URL). */
    activity: z.literal("1").optional(),
  })
  .strict();
export type EventsQuery = z.infer<typeof EventsQuerySchema>;

export function matchesEventFilter(filter: EventsQuery, event: { type: string; workspace?: string }): boolean {
  if (filter.workspace !== undefined && event.workspace !== filter.workspace) return false;
  if (filter.types && filter.types.length > 0) {
    return filter.types.some((t) => (t.endsWith(".*") ? event.type.startsWith(t.slice(0, -1)) : t === event.type));
  }
  return true;
}

/**
 * Per-scope event rule (06 §4, "filtered at the server by token scope"). Default deny: a scope sees only the groups
 * listed for it, and, when it is workspace-bound, only events of its workspaces (events without a workspace are
 * pack-wide and are not hidden by the workspace bound). F4 implements; owner review of the wolf and machine rows is open.
 */
export type EventScopeKind = "owner" | "device" | "wolf" | "machine";
export interface EventScope {
  kind: EventScopeKind;
  /** Workspace bound of a wolf or machine token; absent = unbounded. Ignored for owner and device. */
  workspaces?: readonly string[];
}

export const EVENT_SCOPE_ALLOW: Readonly<Record<EventScopeKind, readonly string[]>> = {
  owner: V1_EVENT_GROUPS,
  device: V1_EVENT_GROUPS,
  // Wolves also see presence, pack and machine events of other machines (06 §4); no usage or update events.
  wolf: ["work", "request", "thread", "presence", "pack", "machine", "wolf", "workspace", "kb", "stream"],
  machine: ["pack", "machine", "wolf", "workspace", "update", "thread", "stream"],
};

export function eventVisibleToScope(scope: EventScope, event: { type: string; workspace?: string }): boolean {
  const allowed = EVENT_SCOPE_ALLOW[scope.kind];
  if (!allowed || !allowed.includes(event.type.split(".")[0]!)) return false;
  if ((scope.kind === "wolf" || scope.kind === "machine") && scope.workspaces && event.workspace !== undefined) {
    return scope.workspaces.includes(event.workspace);
  }
  return true;
}
