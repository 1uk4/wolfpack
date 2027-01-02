export interface DebugRecord {
  v: 1;
  t: number;
  src: "console" | "hub" | "wolf";
  kind: "span" | "count" | "event" | "sample";
  name: string;
  ms?: number;
  bytes?: number;
  trace?: string;
  ids?: { thread?: string; msg?: string; seq?: number; item?: string };
  tags?: { route?: string; stage?: string };
}

export interface RunHeader {
  v: 1;
  run: string;
  commit: string | null;
  dirty: boolean | null;
  tree?: string;
  consoleExportCommit?: string;
  consoleExportDirty?: boolean;
  build: string;
  load: number;
  loadEnd?: number;
  cpus?: number;
  dataSize: Record<string, number> | null;
  conditions: string[];
  repeat: number;
}

type Check = (value: unknown) => boolean;

const matching =
  (pattern: RegExp): Check =>
  (v) =>
    typeof v === "string" && pattern.test(v);
const oneOf =
  (...allowed: unknown[]): Check =>
  (v) =>
    allowed.includes(v);
const amount: Check = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
const token = matching(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
const id = matching(/^[A-Za-z0-9][A-Za-z0-9_.:~/-]{0,79}$/);
const route = matching(/^(\/(v1|:[A-Za-z]{1,32}|[a-z]+([.-][a-z]+)*))+$/);

function only(value: unknown, fields: Record<string, Check>): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return Object.entries(value).every(([key, v]) => Object.hasOwn(fields, key) && fields[key]!(v));
}

const IDS = { thread: id, msg: id, seq: amount, item: id };
const TAGS = { route, stage: token };
const FIELDS: Record<keyof DebugRecord, Check> = {
  v: oneOf(1),
  t: amount,
  src: oneOf("console", "hub", "wolf"),
  kind: oneOf("span", "count", "event", "sample"),
  name: token,
  ms: amount,
  bytes: amount,
  trace: id,
  ids: (v) => only(v, IDS),
  tags: (v) => only(v, TAGS),
};
const REQUIRED = ["v", "t", "src", "kind", "name"] as const;

export function parseRecord(value: unknown): DebugRecord | undefined {
  if (!only(value, FIELDS) || !REQUIRED.every((key) => key in value)) return undefined;
  return value as unknown as DebugRecord;
}
