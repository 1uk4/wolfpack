/**
 * The hub's store of workspace shapes (design 01): one JSON file per workspace under `<dataDir>/workspaces/<name>/shape.json`.
 * Shape only: no paths, branch names or content. Every write is atomic and goes through the push merge, so a stale push is
 * refused and the hub keeps its gates and roles. Routes (F6-4) build on these functions.
 */
import { readFileSync } from "node:fs";
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { writeFileAtomic } from "@wolfpack/memory";
import {
  DEFAULT_WORKSPACE_SHAPE,
  ShapeError,
  StaleRevisionError,
  WorkspaceShapeSchema,
  mergeShapePush,
  recordLimits,
  type PushedShape,
  type RecordLimits,
  type WorkspaceShape,
} from "@wolfpack/protocol";
import { HubError } from "../../server/errors.js";
import { workspaceShapeFile, workspaceShapesDir } from "../../ports/layout.js";

const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;
const badName = (name: string) => new HubError("invalid_request", `workspace name "${name}" must be lower-alnum with hyphens`);

/** Turn the typed shape errors into the hub's error codes; other errors pass through. */
function asHubError(e: unknown): unknown {
  if (e instanceof StaleRevisionError) return new HubError("conflict", e.message, { revision: String(e.current) });
  if (e instanceof ShapeError) return new HubError("invalid_request", e.message);
  return e;
}

/** The stored shape, or undefined when the workspace has none. Throws a HubError when the file is invalid. */
export async function readWorkspaceShape(dataDir: string, name: string): Promise<WorkspaceShape | undefined> {
  if (!NAME_RE.test(name)) throw badName(name);
  let text: string;
  try {
    text = await readFile(workspaceShapeFile(dataDir, name), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
  const r = WorkspaceShapeSchema.safeParse(JSON.parse(text));
  if (!r.success) throw new HubError("invalid_request", `shape of workspace "${name}" is invalid: ${r.error.issues[0]?.message ?? "unknown"}`);
  return r.data;
}

/**
 * The shape of a workspace, read synchronously (the work write path is sync, inside the write queue). A missing, unreadable or invalid shape
 * file gives the default shape: a bad settings file never blocks a work write.
 */
export function shapeOfSync(dataDir: string, name: string): WorkspaceShape {
  try {
    if (NAME_RE.test(name)) {
      const r = WorkspaceShapeSchema.safeParse(JSON.parse(readFileSync(workspaceShapeFile(dataDir, name), "utf8")));
      if (r.success) return r.data;
    }
  } catch {
    /* defaults */
  }
  return DEFAULT_WORKSPACE_SHAPE;
}

/** The adapter kind a workspace's stored shape names, or undefined when it has no valid shape file (unlike shapeOfSync, no default). */
export function storedAdapterKindSync(dataDir: string, name: string): string | undefined {
  try {
    if (!NAME_RE.test(name)) return undefined;
    const r = WorkspaceShapeSchema.safeParse(JSON.parse(readFileSync(workspaceShapeFile(dataDir, name), "utf8")));
    return r.success ? r.data.adapter.kind : undefined;
  } catch {
    return undefined;
  }
}

/** The Record limits of a kind in a workspace (per-kind override, workspace setting, role default). */
export function recordLimitsOf(dataDir: string, name: string, kind: string): RecordLimits {
  return recordLimits(shapeOfSync(dataDir, name), kind);
}

/** Names of every workspace that has a stored shape, sorted. */
export async function listWorkspaceShapes(dataDir: string): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(workspaceShapesDir(dataDir));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  const out: string[] = [];
  for (const n of names) if ((await readWorkspaceShape(dataDir, n).catch(() => undefined)) !== undefined) out.push(n);
  return out.sort();
}

async function write(dataDir: string, name: string, shape: WorkspaceShape): Promise<void> {
  const file = workspaceShapeFile(dataDir, name);
  await mkdir(dirname(file), { recursive: true });
  await writeFileAtomic(file, `${JSON.stringify(shape, null, 2)}\n`);
}

/** Remove a workspace's stored shape (its folder under `<dataDir>/workspaces`). Missing is fine. */
export async function deleteWorkspaceShape(dataDir: string, name: string): Promise<void> {
  if (!NAME_RE.test(name)) throw badName(name);
  await rm(dirname(workspaceShapeFile(dataDir, name)), { recursive: true, force: true });
}

/** Create a workspace with the given roles-free starting shape (default: today's wolfpack shape) at revision 1. Refuses an existing name. */
export async function createWorkspaceShape(dataDir: string, name: string, initial: PushedShape = DEFAULT_WORKSPACE_SHAPE): Promise<WorkspaceShape> {
  if ((await readWorkspaceShape(dataDir, name)) !== undefined) throw new HubError("conflict", `workspace "${name}" already has a shape`);
  const base: WorkspaceShape = { ...initial, revision: 0, gates: initial.gates, roles: {} };
  try {
    const shape = mergeShapePush(base, initial, 0);
    await write(dataDir, name, shape);
    return shape;
  } catch (e) {
    throw asHubError(e);
  }
}

/**
 * Apply a push (`workspace push`): refused when `basedOnRevision` is not the stored revision, hub wins on gates and roles,
 * the file wins on the rest. Returns the new shape and the previous revision (for `workspace.shape-changed`).
 */
export async function pushWorkspaceShape(
  dataDir: string,
  name: string,
  file: PushedShape,
  basedOnRevision: number,
): Promise<{ shape: WorkspaceShape; previous: number }> {
  const current = await readWorkspaceShape(dataDir, name);
  if (!current) throw new HubError("not_found", `workspace "${name}" has no shape`);
  try {
    const shape = mergeShapePush(current, file, basedOnRevision);
    await write(dataDir, name, shape);
    return { shape, previous: current.revision };
  } catch (e) {
    throw asHubError(e);
  }
}

/** Set the hub-owned gates directly, e.g. from `PATCH /v1/workspaces/:id`. Bumps the revision. Roles are never stored here (derived from pack.yaml). */
export async function updateHubOwnedShape(
  dataDir: string,
  name: string,
  patch: Partial<Pick<WorkspaceShape, "gates" | "record" | "instructionsSource">>,
): Promise<{ shape: WorkspaceShape; previous: number }> {
  const current = await readWorkspaceShape(dataDir, name);
  if (!current) throw new HubError("not_found", `workspace "${name}" has no shape`);
  const next = WorkspaceShapeSchema.safeParse({ ...current, ...patch, revision: current.revision + 1 });
  if (!next.success) throw new HubError("invalid_request", next.error.issues[0]?.message ?? "invalid");
  await write(dataDir, name, next.data);
  return { shape: next.data, previous: current.revision };
}
