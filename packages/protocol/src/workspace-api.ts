import { z } from "zod";

/** Workspace API (wolfd): live change sets, branch tree, file contents and the live event stream. Read-only. */

export const WorkspaceFileChangeSchema = z.object({
  path: z.string(),
  status: z.enum(["A", "M", "D"]),
  added: z.number(),
  removed: z.number(),
  binary: z.boolean(),
  source: z.enum(["journal", "watcher", "git"]),
});

export const WorkspaceChangeSetSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  parentSetId: z.string().optional(),
  root: z.string(),
  files: z.array(WorkspaceFileChangeSchema),
  workIds: z.array(z.string()),
  baseRef: z.string().optional(),
  updatedAt: z.number(),
  version: z.number().optional(),
});

/** `?set=<id>` answers one set; without it, every set of the thread. */
export const ThreadChangesResponseSchema = z.object({ sets: z.array(WorkspaceChangeSetSchema).optional(), set: WorkspaceChangeSetSchema.optional() });
export const WorkspaceDiffResponseSchema = z.object({ diff: z.string().optional(), files: z.array(WorkspaceFileChangeSchema).optional(), workIds: z.array(z.string()).optional() });

export const WorkspaceFileResponseSchema = z.object({
  path: z.string(),
  size: z.number(),
  binary: z.boolean(),
  truncated: z.boolean(),
  content: z.string().optional(),
});
export type WorkspaceFileResponse = z.infer<typeof WorkspaceFileResponseSchema>;

/** The branch tree is the BranchNode of wolfd/branches; kept loose on the wire (additive fields). */
export const WorkspaceTreeResponseSchema = z.object({ kind: z.string(), path: z.string(), children: z.array(z.unknown()) }).passthrough();

export const WORKSPACE_EVENT_PATHS_MAX = 200;
export const WorkspaceEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("hello"), boot: z.string(), sets: z.array(z.object({ setId: z.string(), version: z.number() })) }),
  z.object({
    type: z.literal("workspace.change"),
    setId: z.string(),
    threadId: z.string(),
    paths: z.array(z.string()).max(WORKSPACE_EVENT_PATHS_MAX),
    truncated: z.boolean(),
    version: z.number(),
    at: z.string(),
  }),
  z.object({ type: z.literal("workspace.branches"), root: z.string(), at: z.string() }),
  z.object({ type: z.literal("resync") }),
]);
export type WorkspaceEvent = z.infer<typeof WorkspaceEventSchema>;
