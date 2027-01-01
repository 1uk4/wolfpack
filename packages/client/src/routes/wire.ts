/**
 * Wire types for routes whose protocol schema is an inline `shape: "minimal"` object that protocol does not export (F1c placeholder).
 * V1_ROUTES is typed `readonly V1Route[]`, so a type-level lookup by route key cannot infer them; instead `contract.test.ts` checks a
 * sample of every type here against the route's own schema, so drift fails a test. Everything else in ops.ts uses protocol's exports.
 */
import type { CommandKind } from "@wolfpack/protocol";
export type NameRef = { id: string; name?: string };
export type Rev = { revision: string };
export type PackRev = { revision: number; etag: string };
export type Focus = { workspace: string | null; itemId: string | null };
export type Health = {
  ok: true;
  version?: string;
  service?: string;
  host?: string;
  machine?: string;
  uptimeS?: number;
  lag?: Record<string, unknown>;
  hosts?: Record<string, unknown>[];
};
export type MachineCreateBody = { name: string; roles?: string[]; channel?: "stable" | "main"; address?: string; notes?: string };
export type MachineUpdateBody = { roles?: string[]; channel?: string; address?: string | null; notes?: string | null };
export type PackEntry<K extends string> = PackRev & { [P in K]: Record<string, unknown> };
/** One machine in `GET /v1/machines`: its pack entry plus the live link (hubd `machineView`). */
export type MachineView = { name: string; roles: string[]; channel: "stable" | "main"; address?: string; notes?: string; link: string };
/** One wolf in `GET /v1/wolves` `items`: its pack fields plus the live `state` and the host it runs on. */
export type WolfItem = { id: string; name: string; machine?: string; state: string; status?: string; color?: string };
/** The hub's command body (protocol `CommandRequestSchema`): `kind` names the command; `sealed` is the opaque sealed key payload (key.set only); `id` is a client-chosen `c-...` id that the seal binds to. */
export type MachineCommandBody = { kind: CommandKind; args?: Record<string, unknown>; sealed?: string; id?: string };
export type MachineKeys = { keys: { name: string; set: boolean }[]; machineKey?: { publicKey: string; fingerprint: string; changed: boolean } };
/** `machine` is optional: a wolf with none is adopted by the first machine whose link says hello with it. `roles` (workspace -> role) are its subscriptions. */
export type WolfCreateBody = { name: string; machine?: string; [field: string]: unknown };
type RecordLine = { kind: "decision" | "change" | "finding" | "problem"; text: string };
export type AppendRecordBody = { lines: RecordLine[] };
export type RejectRequestBody = { reason?: string };
export type SetFocusBody = { workspace: string; itemId: string };
export type PackDoc = { revision: number; etag: string; pack: Record<string, unknown> };
export type PackPutBody = { pack: Record<string, unknown> };
export type PackPatchBody = { patch: Record<string, unknown> };
export type ConsolePresenceBody = { machine: string; version?: string; channel?: "stable" | "main"; uptimeS?: number; lagMs?: number };
export type { KbCommitRefV1 as KbCommitRef } from "@wolfpack/protocol";
export type KbMatchBody = { text: string; domain?: string };
export type KbMatchResult = { matches: { id: string; score: number }[] };
export type { ContributionInput as ContributionBody } from "@wolfpack/protocol";
export type ContributionRef = { id: string; workspace?: string };
export type UsageRow = {
  day: string;
  machine: string;
  wolf: string;
  workspace?: string;
  step: string;
  item?: string;
  model?: string;
  calls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  apiUsd: number;
  notionalUsd: number;
  otherUsd: number;
  unpriced: number;
};
export type UsageStats = {
  by: string;
  groups: ({ key: string; title?: string | null } & Omit<UsageRow, "day" | "machine" | "wolf" | "workspace" | "step" | "item" | "model">)[];
  total: Omit<UsageRow, "day" | "machine" | "wolf" | "workspace" | "step" | "item" | "model">;
};
/** since/until are UTC days, both inclusive. */
export type UsageFilterQuery = { since?: string; until?: string; wolf?: string; machine?: string; workspace?: string; item?: string; step?: string };
export type UsageRecordBody = { machine: string; day: string; rows: Omit<UsageRow, "day" | "machine">[] };
/** `GET /v1/events` query as the caller writes it: `types` is a comma list of exact types or `group.*` wildcards. */
export type EventsQueryIn = { types?: string; workspace?: string; activity?: "1" };

type LocalKeyRow = {
  slot: string;
  provider: string;
  name: string;
  capabilities: string[];
  keyUrl: string;
  hint: string;
  set: boolean;
  source: "file" | "env" | "none";
  needed: boolean;
  /** The "Use for" ticks: only an explicit false is off. */
  uses: Partial<Record<"chat" | "dictation" | "memory", boolean>>;
};
/** `GET /v1/keys`: what each key slot has on this machine. Never a value or a mask. */
export type LocalKeysList = { local: true; keys: LocalKeyRow[] };
/** `PUT /v1/keys/:slot`: a checked key is saved, a refused one answers `ok: false` (still HTTP 200). */
export type LocalKeySetResult = { ok: true; slot: string; set: boolean } | { ok: false; kind: "rejected" | "network" | "unexpected"; reason: string };
export type LocalKeyRemoveResult = { ok: true; slot: string; set: false } | { ok: false; kind: "env"; reason: string };
