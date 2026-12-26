/**
 * The legacy child registry (`<den>/wolfd/subagents.json`, the whole `{children}` file): no longer live state. Only
 * migrateSubagents reads it, once, to move its records into child-threads.json (child-threads-store.ts); checkRecord is
 * shared with that store.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SubagentStateSchema } from "@wolfpack/protocol";
import type { ChildStore } from "./child-store.js";
import type { ChildRecord, Delivery } from "./subagent-store.js";
import { quarantine } from "../../threads/threads.js";

const registryFile = (den: string) => join(den, "wolfd", "subagents.json");
const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;

/** A record from disk made safe to use, or the reason it is not. */
export function checkRecord(raw: unknown): ChildRecord | string {
  if (!raw || typeof raw !== "object") return "not an object";
  const r = raw as Record<string, unknown>;
  for (const k of ["id", "conversationId", "parentThreadId", "agent", "name", "startedAt"]) if (!str(r[k])) return `missing ${k}`;
  if (!SubagentStateSchema.safeParse(r.state).success) return `bad state ${JSON.stringify(r.state)}`;
  const tokens = typeof r.tokens === "number" && Number.isFinite(r.tokens) && r.tokens >= 0 ? Math.floor(r.tokens) : 0;
  const outbox = Array.isArray(r.outbox)
    ? (r.outbox as unknown[])
        .filter((d): d is Delivery => !!d && typeof d === "object" && typeof (d as Delivery).n === "number" && typeof (d as Delivery).text === "string")
        .map((d) => ({ ...d, id: str(d.id) ? d.id : `${String(r.id).split("/").pop()}.${d.n}` }))
    : [];
  return {
    ...(r as unknown as ChildRecord),
    brief: typeof r.brief === "string" ? r.brief : "",
    tier: typeof r.tier === "string" ? r.tier : "smart",
    cwd: typeof r.cwd === "string" ? r.cwd : "",
    isolation: r.isolation === "worktree" ? "worktree" : "none",
    ownerTaskId: typeof r.ownerTaskId === "string" ? r.ownerTaskId : "",
    runStartedAt: str(r.runStartedAt) ? r.runStartedAt : (r.startedAt as string),
    tokens,
    outbox,
  };
}

/** The saved children. Bad records are skipped and reported; an unreadable file is quarantined (see threads.ts). */
function loadChildren(den: string, onError?: (e: unknown) => void): ChildRecord[] {
  const file = registryFile(den);
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    quarantine(file, e, onError);
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as { children?: unknown[] };
    if (!parsed || !Array.isArray(parsed.children)) throw new Error("subagents.json has no children array");
    const out: ChildRecord[] = [];
    for (const c of parsed.children) {
      const r = checkRecord(c);
      if (typeof r === "string") onError?.(new Error(`subagents.json: skipped a child record (${r})`));
      else out.push(r);
    }
    return out;
  } catch (e) {
    quarantine(file, e, onError);
    return [];
  }
}

function saveChildren(den: string, children: readonly ChildRecord[]): void {
  mkdirSync(join(den, "wolfd"), { recursive: true });
  const tmp = `${registryFile(den)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ children }, null, 2));
  renameSync(tmp, registryFile(den));
}

/** The children kept in `<den>/wolfd/subagents.json`. */
export function fileChildStore(den: string): ChildStore {
  return { load: (onError) => loadChildren(den, onError), save: (all) => saveChildren(den, all) };
}
