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
  version: z.number(),
});

/** Every change set of a thread. */
export const ThreadChangesResponseSchema = z.object({ sets: z.array(WorkspaceChangeSetSchema) });
/** One change set of a thread. */
export const ThreadChangeSetResponseSchema = z.object({ set: WorkspaceChangeSetSchema });
/** Unified diff of one file of a set. */
export const WorkspaceDiffResponseSchema = z.object({ diff: z.string() });
/** The git view of a set against its base ref (advisory). */
export const WorkspaceBaseDiffResponseSchema = z.object({ files: z.array(WorkspaceFileChangeSchema), workIds: z.array(z.string()) });

/**
 * Paths the file and diff routes refuse (403 `forbidden`, details `{reason: "denied"}`), matched per path segment, case-insensitive.
 * `.git` and `.wolfpack/{secrets,keys}` match any segment; `*.sqlite*` only under a den dir.
 */
export const WORKSPACE_FILE_DENYLIST = {
  segments: [".git"],
  names: [/^\.env($|\.)/, /\.(pem|key|p12|pfx)$/, /^id_(rsa|ed25519|ecdsa)/, /^\.npmrc$/, /^\.netrc$/],
  /** A `.wolfpack/` directory followed anywhere later by one of these directory names. */
  wolfpackDirs: ["secrets", "keys"],
  /** `*.sqlite*` is refused when a path segment is `den`. */
  denSqlite: /\.sqlite/,
} as const;

/** True when `rel` (a relative path) may not be read through the workspace API. */
export function isDeniedWorkspacePath(rel: string): boolean {
  const segs = rel
    .split(/[\\/]/)
    .filter(Boolean)
    .map((x) => x.toLowerCase());
  const d = WORKSPACE_FILE_DENYLIST;
  if (segs.some((x) => d.segments.includes(x as never) || d.names.some((re) => re.test(x)))) return true;
  const w = segs.indexOf(".wolfpack");
  if (w >= 0 && segs.slice(w + 1).some((x) => (d.wolfpackDirs as readonly string[]).includes(x))) return true;
  const den = segs.indexOf("den");
  return den >= 0 && segs.slice(den + 1).some((x) => d.denSqlite.test(x));
}

export const WorkspaceFileResponseSchema = z.object({
  path: z.string(),
  size: z.number(),
  binary: z.boolean(),
  truncated: z.boolean(),
  content: z.string().optional(),
});
export type WorkspaceFileResponse = z.infer<typeof WorkspaceFileResponseSchema>;

export const WorkspaceListingResponseSchema = z.object({
  dir: z.string(),
  dirs: z.array(z.object({ path: z.string(), files: z.number(), lines: z.number(), testLines: z.number(), lastChange: z.number().optional() })),
  files: z.array(
    z.object({
      path: z.string(),
      lines: z.number(),
      testLines: z.number(),
      lastChange: z.number().optional(),
      binary: z.boolean().optional(),
      link: z.boolean().optional(),
    }),
  ),
  truncated: z.boolean().optional(),
});
export type WorkspaceListingResponse = z.infer<typeof WorkspaceListingResponseSchema>;

/** The branch tree is the BranchNode of wolfd/branches; kept loose on the wire (additive fields). */
export const WorkspaceTreeResponseSchema = z.record(z.string(), z.unknown());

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
  z.object({
    type: z.literal("workspace.rebuild"),
    jobId: z.string(),
    phase: z.enum(["queued", "clone", "checkout", "step-start", "step-end", "warning", "done", "failed", "aborted"]),
    step: z.string().optional(),
    at: z.string(),
  }),
  z.object({ type: z.literal("resync") }),
]);
export type WorkspaceEvent = z.infer<typeof WorkspaceEventSchema>;

/** Workspace ops (wolfd, owner devices only): cleanup of finished worktrees and rebuild of a workspace from its manifest. */
const AbsRoot = z.string().min(1);
export const WorkspaceCleanupPlanBodySchema = z.object({ root: AbsRoot, paths: z.array(z.string()).optional() }).strict();
const CleanupItemSchema = z.object({
  path: z.string(),
  branch: z.string().optional(),
  kind: z.string(),
  action: z.enum(["remove-worktree+branch", "remove-worktree", "report-only"]),
  reasons: z.array(z.string()),
});
export const WorkspaceCleanupPlanResponseSchema = z.object({ token: z.string(), expiresAt: z.number(), items: z.array(CleanupItemSchema) });
export const WorkspaceCleanupApplyBodySchema = z.object({ root: AbsRoot, token: z.string().min(1), paths: z.array(z.string()) }).strict();
export const WorkspaceCleanupApplyResponseSchema = z.object({
  results: z.array(
    z.object({
      path: z.string(),
      branch: z.string().optional(),
      ok: z.boolean(),
      outcome: z.enum(["removed", "partial", "refused"]),
      removedWorktree: z.boolean(),
      removedBranch: z.boolean(),
      reason: z.string().optional(),
    }),
  ),
});
export const WorkspaceRebuildPlanBodySchema = z.object({ root: AbsRoot }).strict();
export const WorkspaceRebuildPlanResponseSchema = z.object({
  manifest: z.object({
    name: z.string(),
    origin: z.string(),
    base: z.string(),
    setup: z.array(z.object({ name: z.string().optional(), run: z.array(z.string()), timeoutSec: z.number().optional() })),
    env: z.array(z.string()),
  }),
  digest: z.string(),
  manifestRef: z.string(),
  targetDir: z.string(),
  warnings: z.array(z.string()),
});
export const WorkspaceRebuildBodySchema = z.object({ root: AbsRoot, digest: z.string().min(1), force: z.boolean().optional() }).strict();
export const WorkspaceRebuildStartResponseSchema = z.object({ jobId: z.string() });
export const WorkspaceRebuildResultSchema = z.object({
  ok: z.boolean(),
  steps: z.array(z.object({ name: z.string(), ms: z.number(), code: z.number().nullable(), timedOut: z.boolean(), queueMs: z.number().optional() })),
  cloneMs: z.number(),
  checkoutMs: z.number(),
  totalMs: z.number(),
  timeToUsableMs: z.number().optional(),
  missingEnv: z.array(z.string()),
  warnings: z.array(z.string()),
  error: z.string().optional(),
  stale: z.boolean().optional(),
});
/** A rebuild job. Finished jobs are kept for the last 20 starts; older ones answer 404. */
export const WorkspaceRebuildJobSchema = z.object({
  jobId: z.string(),
  state: z.enum(["running", "done", "failed", "aborted"]),
  targetDir: z.string(),
  digest: z.string(),
  manifestRef: z.string(),
  startedAt: z.number(),
  result: WorkspaceRebuildResultSchema.optional(),
});
export const WorkspaceRebuildAbortResponseSchema = z.object({ aborted: z.boolean() });
export type WorkspaceCleanupPlanBody = z.infer<typeof WorkspaceCleanupPlanBodySchema>;
export type WorkspaceCleanupApplyBody = z.infer<typeof WorkspaceCleanupApplyBodySchema>;
export type WorkspaceRebuildPlanBody = z.infer<typeof WorkspaceRebuildPlanBodySchema>;
export type WorkspaceRebuildBody = z.infer<typeof WorkspaceRebuildBodySchema>;
