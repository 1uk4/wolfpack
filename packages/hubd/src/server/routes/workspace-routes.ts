/**
 * The v1 workspace routes (F6-4, F6-13; decision 0026). A workspace is a registry entry (label, description, color, KB folder: the pack's
 * `workspaces`) plus a hub-held shape (workspace-shapes.ts). Create and delete go through the registry's own write path, so the KB's declared
 * domains (the pack's `workspaces`) stay in step (decision 0003). Shape writes emit `workspace.shape-changed`.
 */
import {
  DEFAULT_WORKSPACE_SHAPE,
  WorkspaceShapePushSchema,
  workspaceRolesOf,
  type WolfRole,
  type PushedShape,
  type WorkspaceShape,
  type WorkspaceSummary,
  type WorkspaceView,
} from "@wolfpack/protocol";
import { HubError } from "../errors.js";
import type { createRegistry } from "../../services/registry/registry.js";
import {
  createWorkspaceShape,
  deleteWorkspaceShape,
  listWorkspaceShapes,
  pushWorkspaceShape,
  readWorkspaceShape,
  updateHubOwnedShape,
} from "../../services/workspaces/workspace-shapes.js";

type Registry = ReturnType<typeof createRegistry>;
interface Domain {
  name: string;
  label?: string;
  description?: string;
  color?: string;
  created?: string;
}

export interface WorkspaceRoutesOptions {
  dataDir: string;
  registry: Registry;
  /** The pack's per-wolf role maps (pack.yaml): the source of the shape's derived, read-only `roles`. */
  wolves: () => Promise<Record<string, { roles?: Record<string, WolfRole> }>>;
  /** Called after a shape write landed. `previous` is null for a first revision. Never throws into the write. */
  onShapeChanged: (e: { workspace: string; revision: number; previous: number | null }) => void;
}

const strip = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

export function createWorkspaceRoutes(opts: WorkspaceRoutesOptions) {
  const { dataDir, registry } = opts;
  const domains = () => registry.list("domains") as Domain[];
  const domain = (id: string): Domain => registry.get("domains", id) as Domain; // not_found when unknown

  const summary = (d: Domain, shape: WorkspaceShape | undefined): WorkspaceSummary => ({
    id: d.name,
    name: d.name,
    ...strip({ label: d.label, description: d.description, color: d.color, created: d.created }),
    revision: shape?.revision ?? null,
    ...(shape ? { instructionsSource: shape.instructionsSource ?? (shape.adapter.kind === "folder" ? ("hub" as const) : ("repo" as const)) } : {}),
  });
  const view = async (id: string): Promise<WorkspaceView> => {
    const d = domain(id);
    const shape = await readWorkspaceShape(dataDir, id);
    return { ...summary(d, shape), shape: (shape ? await withRoles(id, shape) : null) as WorkspaceView["shape"] };
  };
  /** A shape as served: `roles` is read from pack.yaml every time, never from what the shape file holds. */
  const withRoles = async (id: string, shape: WorkspaceShape): Promise<WorkspaceShape> => ({ ...shape, roles: workspaceRolesOf(await opts.wolves(), id) });
  const changed = (workspace: string, revision: number, previous: number | null) => {
    try {
      opts.onShapeChanged({ workspace, revision, previous });
    } catch (e) {
      console.error(`hubd: workspace.shape-changed listener failed: ${(e as Error).message}`);
    }
  };

  return {
    async list(): Promise<{ items: WorkspaceSummary[]; next: null }> {
      const have = new Set(await listWorkspaceShapes(dataDir));
      const items: WorkspaceSummary[] = [];
      for (const d of domains()) items.push(summary(d, have.has(d.name) ? await readWorkspaceShape(dataDir, d.name) : undefined));
      return { items, next: null };
    },

    get: view,

    /** Registry entry first (name rules, conflict, KB folder), then the default shape at revision 1. */
    async create(body: { name: string; label?: string; description?: string; color?: string }): Promise<WorkspaceView> {
      await registry.create("domains", strip(body));
      if ((await readWorkspaceShape(dataDir, body.name)) === undefined) {
        const shape = await createWorkspaceShape(dataDir, body.name, DEFAULT_WORKSPACE_SHAPE);
        changed(body.name, shape.revision, null);
      }
      return view(body.name);
    },

    /** Registry settings through the registry; gates through the hub-owned shape update. Roles are not settable here (derived from pack.yaml, decision 0027). */
    async update(
      id: string,
      settings: {
        label?: string;
        description?: string;
        color?: string;
        gates?: WorkspaceShape["gates"];
        record?: WorkspaceShape["record"];
        instructionsSource?: "hub" | "repo";
      },
    ): Promise<WorkspaceView> {
      domain(id);
      const { gates, record, instructionsSource, ...reg } = settings;
      const owned = strip({ gates, record, instructionsSource });
      const wantsGates = Object.keys(owned).length > 0;
      // Validate the stored shape first (a corrupt file throws here), apply the registry change, and only then the gates and the event: a
      // failure on either side leaves no event behind and no half-applied settings from a later step.
      const stored = wantsGates ? await readWorkspaceShape(dataDir, id) : undefined;
      if (Object.keys(strip(reg)).length) await registry.update("domains", id, strip(reg));
      if (wantsGates) {
        if (stored === undefined) await createWorkspaceShape(dataDir, id, DEFAULT_WORKSPACE_SHAPE);
        const { shape, previous } = await updateHubOwnedShape(dataDir, id, owned);
        changed(id, shape.revision, previous);
      }
      return view(id);
    },

    /** Registry delete (409 while a wolf subscribes), then the shape. The KB folder stays. */
    async remove(id: string): Promise<{ deleted: string }> {
      const deleted = (await registry.remove("domains", id)) as string;
      await deleteWorkspaceShape(dataDir, id);
      return { deleted };
    },

    /** A push from workspace.yaml. A registry workspace with no shape yet takes the pushed one as revision 1 (basedOnRevision must be 0). */
    async pushShape(id: string, body: unknown): Promise<{ revision: number; shape: WorkspaceShape }> {
      domain(id);
      const wrapped = (body ?? {}) as { shape?: unknown };
      const parsed = WorkspaceShapePushSchema.safeParse(wrapped.shape);
      if (!parsed.success) throw new HubError("invalid_request", parsed.error.issues[0]?.message ?? "invalid shape");
      const { basedOnRevision, ...file } = parsed.data;
      if ((await readWorkspaceShape(dataDir, id)) === undefined) {
        if (basedOnRevision !== 0) throw new HubError("conflict", `workspace "${id}" has no shape yet: push with basedOnRevision 0`, { revision: "0" });
        const shape = await createWorkspaceShape(dataDir, id, file as PushedShape);
        changed(id, shape.revision, null);
        return { revision: shape.revision, shape: await withRoles(id, shape) };
      }
      const { shape, previous } = await pushWorkspaceShape(dataDir, id, file as PushedShape, basedOnRevision);
      changed(id, shape.revision, previous);
      return { revision: shape.revision, shape: await withRoles(id, shape) };
    },
  };
}
