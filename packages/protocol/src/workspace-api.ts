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
  const segs = rel.split(/[\\/]/).filter(Boolean).map((x) => x.toLowerCase());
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
  files: z.array(z.object({ path: z.string(), lines: z.number(), testLines: z.number(), lastChange: z.number().optional(), binary: z.boolean().optional(), link: z.boolean().optional() })),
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
  z.object({ type: z.literal("resync") }),
]);
export type WorkspaceEvent = z.infer<typeof WorkspaceEventSchema>;
