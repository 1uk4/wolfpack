/**
 * The workspace shape: kinds, stages, placement, gates, adapter kind and capabilities (design 01, 05 §5).
 * Pure vocabulary and validation. No paths, branch names or content ever live here (01 Adapters).
 * Code reads roles and phases, never kind or stage names; names appear only in the default-shape data below.
 */
import { PHASES, ROLES, type Phase, type Role } from "./phase.js";
import type { WolfRole } from "./roles.js";

export const SHAPE_VERSION = 1 as const;

export const ADAPTER_KINDS = ["folder", "git", "github"] as const;
export type AdapterKind = (typeof ADAPTER_KINDS)[number];

export const CAPABILITIES = ["isolate", "status", "history", "review"] as const;
export type Capability = (typeof CAPABILITIES)[number];
export type Capabilities = Readonly<Record<Capability, boolean>>;

/** Gate values: `owner` needs the owner's approval, `none` skips it (01). */
export const GATE_VALUES = ["owner", "none"] as const;
export type GateValue = (typeof GATE_VALUES)[number];
export const GATES = ["graduate", "archive", "reassign"] as const;
export type GateName = (typeof GATES)[number];
export type Gates = Readonly<Record<GateName, GateValue>>;

/** Parent entry meaning "may stand alone". Always allowed (05 §4), listing it is optional. */
export const NO_PARENT = "none";

export interface KindDef {
  name: string;
  role: Role;
  /** Kind names allowed as parent. `none` (stand alone) is always allowed. */
  parents: readonly string[];
  /** Needs success criteria to enter the ready phase or later (05 §2). */
  needsCriteria: boolean;
  /** Allowed stages for this kind; absent = every stage of the workspace. */
  stages?: readonly string[];
}

export interface StageDef {
  name: string;
  phase: Phase;
}

export interface WorkspaceShape {
  version: typeof SHAPE_VERSION;
  /** Hub-held counter, bumped on every accepted push. A push carries the revision it was based on. */
  revision: number;
  kinds: readonly KindDef[];
  /** In pipeline order. */
  stages: readonly StageDef[];
  placement: { maxDeliverableDepth: number };
  gates: Gates;
  /** Record caps (design 02 section 3): workspace-wide limits plus a per-kind override. Absent = the role defaults. */
  record?: RecordSettings;
  adapter: { kind: AdapterKind; capabilities: Capabilities };
  /** Hub-owned (0119): where instructions come from when the hub has none. Absent = "repo" ("hub" for the folder adapter). Never changed by a shape push. */
  instructionsSource?: "hub" | "repo";
  /** Wolf roles, derived from pack.yaml and written by the hub only; never taken from a pushed file (01). */
  roles: Readonly<Record<string, WolfRole>>;
}

export const DEFAULT_MAX_DELIVERABLE_DEPTH = 2;

/** The three Record limits: characters in one line, lines in one call, characters in the whole Record. */
export interface RecordLimits {
  lineMax: number;
  linesPerCall: number;
  totalMax: number;
}
export type RecordSettings = Partial<RecordLimits> & { kinds?: Readonly<Record<string, Partial<RecordLimits>>> };

/** The shipped defaults (a task; a deliverable has a 4000 total). Only defaults: a workspace overrides them. */
export const RECORD_DEFAULTS: Readonly<RecordLimits> = { lineMax: 240, linesPerCall: 20, totalMax: 6000 };
export const RECORD_DEFAULT_TOTAL_DELIVERABLE = 4000;
/** The Record is full: 409 `log_full`. One code for the hub and for memory's log writer. */
export const LOG_FULL = "log_full";

/** The limits of one kind: per-kind override, then the workspace setting, then the role default. An unknown kind gets the unit defaults. */
export function recordLimits(shape: WorkspaceShape | undefined, kind: string): RecordLimits {
  const role = shape?.kinds.find((k) => k.name === kind)?.role ?? (kind === "feature" ? "deliverable" : "unit");
  const base: RecordLimits = { ...RECORD_DEFAULTS, totalMax: role === "deliverable" ? RECORD_DEFAULT_TOTAL_DELIVERABLE : RECORD_DEFAULTS.totalMax };
  const set = shape?.record;
  const pick = (o: Partial<RecordLimits> | undefined): Partial<RecordLimits> =>
    Object.fromEntries(Object.entries(o ?? {}).filter(([k, v]) => k !== "kinds" && typeof v === "number")) as Partial<RecordLimits>;
  return { ...base, ...pick(set), ...pick(set?.kinds?.[kind]) };
}

/** What each adapter kind can do (01 Adapters). */
export const ADAPTER_CAPABILITIES: Readonly<Record<AdapterKind, Capabilities>> = {
  folder: { isolate: false, status: false, history: false, review: false },
  git: { isolate: true, status: true, history: true, review: false },
  github: { isolate: true, status: true, history: true, review: true },
};

export type ShapeErrorCode =
  | "no_unit_kind"
  | "no_done_stage"
  | "no_closed_stage"
  | "duplicate_kind"
  | "duplicate_stage"
  | "unknown_role"
  | "unknown_phase"
  | "unknown_parent"
  | "unknown_kind_stage"
  | "bad_depth"
  | "bad_gate"
  | "bad_adapter"
  | "bad_record_limit";

export interface ShapeIssue {
  code: ShapeErrorCode;
  message: string;
}

/** Thrown by `assertValidShape`; `issues` lists every problem found. */
export class ShapeError extends Error {
  constructor(readonly issues: readonly ShapeIssue[]) {
    super(`invalid workspace shape: ${issues.map((i) => `${i.code}: ${i.message}`).join("; ")}`);
    this.name = "ShapeError";
  }
  get codes(): ShapeErrorCode[] {
    return this.issues.map((i) => i.code);
  }
}

/** Every problem with a shape, empty when valid (05 §5: at least one unit kind, one done-phase and one closed-phase stage). */
export function validateShape(shape: WorkspaceShape): ShapeIssue[] {
  const out: ShapeIssue[] = [];
  const add = (code: ShapeErrorCode, message: string) => out.push({ code, message });

  const kindNames = new Set<string>();
  for (const k of shape.kinds) {
    if (kindNames.has(k.name)) add("duplicate_kind", `kind "${k.name}" is listed twice`);
    kindNames.add(k.name);
    if (!(ROLES as readonly string[]).includes(k.role)) add("unknown_role", `kind "${k.name}" has role "${k.role}"`);
  }
  const stageNames = new Set<string>();
  for (const s of shape.stages) {
    if (stageNames.has(s.name)) add("duplicate_stage", `stage "${s.name}" is listed twice`);
    stageNames.add(s.name);
    if (!(PHASES as readonly string[]).includes(s.phase)) add("unknown_phase", `stage "${s.name}" has phase "${s.phase}"`);
  }
  for (const k of shape.kinds) {
    for (const p of k.parents) {
      if (p !== NO_PARENT && !kindNames.has(p)) add("unknown_parent", `kind "${k.name}" lists unknown parent "${p}"`);
    }
    for (const s of k.stages ?? []) {
      if (!stageNames.has(s)) add("unknown_kind_stage", `kind "${k.name}" lists unknown stage "${s}"`);
    }
  }
  if (!shape.kinds.some((k) => k.role === "unit")) add("no_unit_kind", "a workspace needs at least one unit kind");
  if (!shape.stages.some((s) => s.phase === "done")) add("no_done_stage", "a workspace needs at least one stage in the done phase");
  if (!shape.stages.some((s) => s.phase === "closed")) add("no_closed_stage", "a workspace needs at least one stage in the closed phase");
  if (!Number.isInteger(shape.placement.maxDeliverableDepth) || shape.placement.maxDeliverableDepth < 1) {
    add("bad_depth", "deliverable nesting depth must be an integer of at least 1");
  }
  for (const g of GATES) {
    if (!(GATE_VALUES as readonly string[]).includes(shape.gates[g])) add("bad_gate", `gate "${g}" must be owner or none`);
  }
  const limitOk = (v: unknown) => v === undefined || (typeof v === "number" && Number.isInteger(v) && v >= 1);
  const rec = shape.record;
  if (rec) {
    for (const [k, v] of Object.entries(rec)) if (k !== "kinds" && !limitOk(v)) add("bad_record_limit", `record.${k} must be a positive integer`);
    for (const [kind, o] of Object.entries(rec.kinds ?? {})) {
      if (!kindNames.has(kind)) add("bad_record_limit", `record.kinds names unknown kind "${kind}"`);
      for (const [k, v] of Object.entries(o)) if (!limitOk(v)) add("bad_record_limit", `record.kinds.${kind}.${k} must be a positive integer`);
    }
  }
  if (!(ADAPTER_KINDS as readonly string[]).includes(shape.adapter.kind)) add("bad_adapter", `unknown adapter kind "${shape.adapter.kind}"`);
  return out;
}

/** Throws a `ShapeError` when the shape is invalid. */
export function assertValidShape(shape: WorkspaceShape): void {
  const issues = validateShape(shape);
  if (issues.length > 0) throw new ShapeError(issues);
}

/** A pushed shape (from `workspace.yaml`): no hub-owned fields, and the revision it was based on. */
export type PushedShape = Omit<WorkspaceShape, "revision" | "roles" | "instructionsSource">;

export class StaleRevisionError extends Error {
  constructor(
    readonly current: number,
    readonly based: number,
  ) {
    super(`stale push: workspace shape is at revision ${current}, the push was based on ${based}`);
    this.name = "StaleRevisionError";
  }
}

/**
 * Merge a push into the hub's shape (01 Sync): a push based on any revision but the current one is refused;
 * the hub wins on gates and roles, the file wins on everything else. The result is validated and carries revision + 1.
 */
export function mergeShapePush(hub: WorkspaceShape, file: PushedShape, basedOnRevision: number): WorkspaceShape {
  if (basedOnRevision !== hub.revision) throw new StaleRevisionError(hub.revision, basedOnRevision);
  const merged: WorkspaceShape = {
    ...file,
    version: SHAPE_VERSION,
    revision: hub.revision + 1,
    gates: hub.gates,
    ...(hub.instructionsSource ? { instructionsSource: hub.instructionsSource } : {}),
    // Record caps are settable from the file and from the hub settings: the file wins when it has them, else the hub's stay.
    ...((file.record ?? hub.record) ? { record: file.record ?? hub.record } : {}),
    roles: hub.roles,
  };
  assertValidShape(merged);
  return merged;
}

/** Today's wolfpack workspace as data (05 §1). The only place kind and stage names appear. */
export const DEFAULT_WORKSPACE_SHAPE: WorkspaceShape = {
  version: SHAPE_VERSION,
  revision: 1,
  kinds: [
    { name: "initiative", role: "container", parents: [], needsCriteria: false },
    { name: "feature", role: "deliverable", parents: ["initiative"], needsCriteria: false },
    { name: "task", role: "unit", parents: ["feature", "initiative"], needsCriteria: true },
    { name: "issue", role: "unit", parents: ["feature", "initiative"], needsCriteria: false },
    { name: "spike", role: "unit", parents: ["feature", "initiative"], needsCriteria: false },
    { name: "idea", role: "note", parents: [], needsCriteria: false, stages: ["idea", "cancelled"] },
  ],
  stages: [
    { name: "idea", phase: "open" },
    { name: "plan", phase: "open" },
    { name: "feasibility", phase: "ready" },
    { name: "approved", phase: "ready" },
    { name: "in_build", phase: "active" },
    { name: "blocked", phase: "waiting" },
    { name: "shipped", phase: "done" },
    { name: "live", phase: "done" },
    { name: "cancelled", phase: "closed" },
  ],
  placement: { maxDeliverableDepth: DEFAULT_MAX_DELIVERABLE_DEPTH },
  gates: { graduate: "owner", archive: "owner", reassign: "owner" },
  adapter: { kind: "git", capabilities: ADAPTER_CAPABILITIES.git },
  roles: {},
};
