/**
 * Demo data for `#/workspaces?demo=1`: two machines (mac-demo local, remote-1 remote, one remote workspace offline), workspaces wolfpack and orchard,
 * a base plus three threads (one with two sub-agent sets), A/M/D/binary files, real unified diffs, branch-tree health and a ticker that bumps a set.
 * Never used unless the page is opened with `?demo=1`.
 */
import type { WorkspaceEvent } from "@wolfpack/protocol";
import type { StoreSet } from "./events-store.ts";
import type { FileChange } from "./changes-model.ts";
import type { WorkspaceInstance } from "./registry.ts";

export interface DemoThread {
  id: string;
  title: string;
  wolf: string;
  branch: string;
  parentThreadId?: string;
  live?: string;
}
export interface DemoFile {
  path: string;
  content: string;
}

const f = (status: "A" | "M" | "D", path: string, added: number, removed: number, binary = false): FileChange => ({
  path,
  status,
  added,
  removed,
  binary,
  source: "journal",
});
const NOW = Date.parse("2026-12-15T10:00:00Z");

export const DEMO_INSTANCES: WorkspaceInstance[] = [
  {
    id: "i-mac-wolfpack",
    workspace: "wolfpack",
    host: "mac-demo",
    wolf: "ada",
    path: "/Users/demo/Code/wolfpack",
    manifestRef: "pack@a1b2c3d",
    seenAt: "2026-12-15T09:59:50Z",
    presence: "online",
  },
  {
    id: "i-mac-orchard",
    workspace: "orchard",
    host: "mac-demo",
    wolf: "juno",
    path: "/Users/demo/Code/orchard",
    manifestRef: "pack@a1b2c3d",
    seenAt: "2026-12-15T09:59:50Z",
    presence: "online",
  },
  {
    id: "i-sfo-wolfpack",
    workspace: "wolfpack",
    host: "remote-1",
    wolf: "orion",
    path: "/srv/wolfpack",
    manifestRef: "pack@a1b2c3d",
    seenAt: "2026-12-15T09:59:40Z",
    presence: "online",
  },
  {
    id: "i-sfo-orchard",
    workspace: "orchard",
    host: "remote-1",
    wolf: "vega",
    path: "/srv/orchard",
    manifestRef: "pack@9f8e7d6",
    seenAt: "2026-12-15T08:12:00Z",
    presence: "offline",
  },
];

/** Wolves of instances that answer 503 (machine offline). */
export const OFFLINE_WOLVES = new Set(["vega"]);

export const DEMO_THREADS: Record<string, DemoThread[]> = {
  ada: [
    { id: "t-kb", title: "kb loop", wolf: "ada", branch: "feat/g6G5KJb-kb-loop-measurement", live: "ada editing packages/wolfd/src/kb-mirror.ts" },
    { id: "t-sl", title: "slider fix", wolf: "ada", branch: "fix/slider-snap" },
    { id: "t-us", title: "usage report", wolf: "ada", branch: "feat/S9U5Eb3-usage-report" },
    { id: "t-us-a", title: "usage report · hub counters", wolf: "ada", branch: "feat/S9U5Eb3-usage-report", parentThreadId: "t-us" },
    { id: "t-us-b", title: "usage report · console tables", wolf: "ada", branch: "feat/S9U5Eb3-usage-report", parentThreadId: "t-us" },
  ],
  juno: [{ id: "t-hh", title: "hand history", wolf: "juno", branch: "feat/hand-history" }],
  orion: [{ id: "t-or", title: "deploy script", wolf: "orion", branch: "feat/deploy-script" }],
  vega: [{ id: "t-vg", title: "nightly sync", wolf: "vega", branch: "feat/nightly-sync" }],
};

const FILES: Record<string, FileChange[]> = {
  "s-kb": [
    f("A", "packages/wolfd/src/kb-mirror.ts", 184, 0),
    f("A", "packages/wolfd/src/kb-mirror.test.ts", 103, 0),
    f("A", "packages/wolfd/src/wolfd/hub/kb-tools.ts", 41, 0),
    f("M", "packages/wolfd/src/wolfd/activity/activity-kb.ts", 20, 7),
    f("M", "packages/wolfd/src/wolfd/threads/thread.ts", 3, 3),
    f("D", "packages/wolfd/src/wolfd/legacy-kb.ts", 0, 58),
    f("M", "apps/console/src/systems/knowledge/hooks.ts", 6, 1),
    f("A", "apps/console/src/systems/knowledge/views/usage.tsx", 116, 0),
    f("M", "docs/assets/kb-loop.png", 0, 0, true),
    f("M", "packages/agents/agents/worker.md", 1, 0),
  ],
  "s-sl": [f("M", "apps/console/src/shared/ui/slider.tsx", 8, 2), f("A", "apps/console/src/shared/ui/slider.test.tsx", 4, 1)],
  "s-us": [f("M", "packages/hubd/src/server.ts", 15, 2), f("M", "packages/protocol/src/activity.ts", 6, 0)],
  "s-us-a": [f("A", "packages/hubd/src/kb-usage.ts", 181, 0), f("A", "packages/hubd/src/kb-usage.test.ts", 140, 0)],
  "s-us-b": [
    f("A", "apps/console/src/systems/knowledge/model/usage.ts", 37, 0),
    f("M", "apps/console/src/systems/knowledge/views/knowledge-page.test.tsx", 42, 1),
  ],
  "s-hh": [f("M", "src/hands/history.ts", 30, 4), f("A", "src/hands/history.test.ts", 24, 5)],
  "s-or": [f("M", "deploy/hubd/install.sh", 9, 3)],
  "s-vg": [f("M", "scripts/sync.sh", 4, 4)],
};
const SET_OF: Record<string, { threadId: string; parentSetId?: string; root: string; workIds: string[] }> = {
  "s-kb": { threadId: "t-kb", root: "/Users/demo/Code/wolfpack", workIds: ["work-wolfpack-g6G5KJb"] },
  "s-sl": { threadId: "t-sl", root: "/Users/demo/Code/wolfpack", workIds: [] },
  "s-us": { threadId: "t-us", root: "/Users/demo/Code/wolfpack", workIds: ["work-wolfpack-S9U5Eb3"] },
  "s-us-a": { threadId: "t-us-a", parentSetId: "s-us", root: "/Users/demo/Code/wolfpack", workIds: ["work-wolfpack-S9U5Eb3"] },
  "s-us-b": { threadId: "t-us-b", parentSetId: "s-us", root: "/Users/demo/Code/wolfpack", workIds: ["work-wolfpack-FtJQRtW"] },
  "s-hh": { threadId: "t-hh", root: "/Users/demo/Code/orchard", workIds: [] },
  "s-or": { threadId: "t-or", root: "/srv/wolfpack", workIds: [] },
  "s-vg": { threadId: "t-vg", root: "/srv/orchard", workIds: [] },
};
const versions: Record<string, number> = Object.fromEntries(Object.keys(FILES).map((k) => [k, 1]));
let ticks = 0;

export function demoSet(id: string): StoreSet {
  const m = SET_OF[id]!;
  return { id, ...m, files: FILES[id]!.map((x) => ({ ...x })), baseRef: "wolf/demo", updatedAt: NOW + ticks * 5000, version: versions[id]! };
}
export const demoSetsOf = (threadId: string): StoreSet[] =>
  Object.keys(SET_OF)
    .filter((id) => SET_OF[id]!.threadId === threadId)
    .map(demoSet);

/** Bumps the "kb loop" set: the first tick grows a file, later ticks add lines, so a live page visibly moves. */
export function demoBump(): WorkspaceEvent {
  ticks++;
  versions["s-kb"] = (versions["s-kb"] ?? 1) + 1;
  const kb = FILES["s-kb"]!;
  const hit = kb.find((x) => x.path.endsWith("kb-mirror.ts"))!;
  hit.added += 3 + (ticks % 4);
  if (ticks === 2) kb.push(f("A", "packages/wolfd/src/wolfd/hub/kb-tools.test.ts", 22, 0));
  return {
    type: "workspace.change",
    setId: "s-kb",
    threadId: "t-kb",
    paths: [hit.path],
    truncated: false,
    version: versions["s-kb"]!,
    at: new Date(NOW + ticks * 5000).toISOString(),
  };
}
export const demoHello = (): WorkspaceEvent => ({
  type: "hello",
  boot: "demo-boot",
  sets: Object.keys(versions).map((setId) => ({ setId, version: versions[setId]! })),
});

const REAL: Record<string, string> = {
  "packages/wolfd/src/wolfd/hub/kb-tools.ts": `diff --git a/packages/wolfd/src/wolfd/hub/kb-tools.ts b/packages/wolfd/src/wolfd/hub/kb-tools.ts
new file mode 100644
--- /dev/null
+++ b/packages/wolfd/src/wolfd/hub/kb-tools.ts
@@ -0,0 +1,12 @@
+/** kb_map, kb_read and kb_search: read-only tools over the local kb-mirror, for the wolf and its sub-agents. */
+import { adaptToDurable } from "../adapters/durable.js";
+import { Type, defineExtension, defineTool, type Tool, type ToolResult } from "../extension-api.js";
+import { KbMirror, formatKbSearchLines, normalizeKbId } from "../kb-mirror.js";
+
+const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t }], ...(isError ? { isError } : {}) });
+
+export function createKbTools(mirror: KbMirror): Tool[] {
+  return [
+    defineTool({ name: "kb_map", description: "Browse the knowledge base.", parameters: Type.Object({ domain: Type.Optional(Type.String()) }), execute: async (a) => text(await mirror.map(normalizeKbId(a.domain) || undefined)) }),
+    defineTool({ name: "kb_read", description: "Read one entry by id.", parameters: Type.Object({ id: Type.String() }), execute: async (a) => text((await mirror.read(normalizeKbId(a.id))) ?? "not found") }),
+  ];
+}
`,
  "packages/wolfd/src/wolfd/activity/activity-kb.ts": `diff --git a/packages/wolfd/src/wolfd/activity/activity-kb.ts b/packages/wolfd/src/wolfd/activity/activity-kb.ts
index 3a1f0c2..8b9d4e7 100644
--- a/packages/wolfd/src/wolfd/activity/activity-kb.ts
+++ b/packages/wolfd/src/wolfd/activity/activity-kb.ts
@@ -6,9 +6,11 @@
  *  - \`guarded_bash\` (sub-agents) is \`bash\`; \`grep\` / \`find\` / \`ls\` take their \`path\` arg.
- *  - \`kb_*\` tools (none exist today; kept for when one does): args \`entryId\` / \`sectionId\` / \`domain\`.
+ *  - \`kb_read\` -> its entry; \`kb_map\` / \`kb_search\` with a domain -> that domain (without one: no target).
+ *  - any other \`kb_*\` tool: args \`entryId\` / \`sectionId\` / \`domain\` (entry, else section, else domain).
  */
 import { kbEntryOfPath } from "./activity-publisher.js";
+import { isSafeKbId, normalizeKbId } from "../kb-mirror.js";
 
@@ -60,11 +62,16 @@ export function kbTargetsOfTool(toolName: string, args: unknown): KbTarget[] {
-    if (toolName.startsWith("kb_")) {
+    if (toolName === "kb_read" || toolName === "kb_map" || toolName === "kb_search") {
+      if (toolName === "kb_read") {
+        const id = sid(a.id);
+        return id ? [{ kind: "kb-entry", id }] : [];
+      }
+      const domain = sid(a.domain);
+      return domain ? [{ kind: "domain", id: domain, domain }] : [];
+    }
`,
};

/** A unified diff for one file of a demo set: the real ones above, else a generated hunk with exactly the file's +/- counts. */
export function demoDiff(setId: string, path: string): string {
  if (REAL[path]) return REAL[path]!;
  const file = FILES[setId]?.find((x) => x.path === path);
  if (!file) return "";
  if (file.binary) return `diff --git a/${path} b/${path}\nBinary files a/${path} and b/${path} differ\n`;
  const name = path.split("/").pop()!.replace(/\W+/g, "_");
  const a = Math.min(file.added, 40);
  const r = Math.min(file.removed, 40);
  const head =
    file.status === "A"
      ? `new file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${a} @@`
      : file.status === "D"
        ? `deleted file mode 100644\n--- a/${path}\n+++ /dev/null\n@@ -1,${r} +0,0 @@`
        : `--- a/${path}\n+++ b/${path}\n@@ -10,${r + 2} +10,${a + 2} @@`;
  const ctx = file.status === "M" ? [" // before", ...[]] : [];
  const lines = [
    ...ctx,
    ...Array.from({ length: r }, (_, i) => `-const ${name}_old${i} = ${i};`),
    ...Array.from({ length: a }, (_, i) => `+const ${name}_new${i} = ${i};`),
    ...(file.status === "M" ? [" // after"] : []),
  ];
  return `diff --git a/${path} b/${path}\n${head}\n${lines.join("\n")}\n`;
}

/** The branch tree of an instance, with health: merged, stale, dirty, safeToDelete. */
/** Branches the demo cleanup removed; the tree and the next plan no longer show them. */
const REMOVED = new Set<string>();
export function demoTree(root: string): Record<string, unknown> {
  const n = (
    name: string,
    branch: string,
    o: { ahead?: number; behind?: number; merged?: boolean; stale?: boolean; dirty?: boolean; safeToDelete?: boolean; children?: unknown[] },
  ) => ({
    name,
    branch,
    stats: { ahead: o.ahead ?? 0, behind: o.behind ?? 0 },
    health: { merged: !!o.merged, stale: !!o.stale, dirty: !!o.dirty },
    safeToDelete: !!o.safeToDelete,
    children: o.children ?? [],
  });
  return {
    ...n("base", root.includes("orchard") ? "master" : "wolf/demo", {
      children: [
        n("kb loop", "feat/g6G5KJb-kb-loop-measurement", { ahead: 9, behind: 2, dirty: true }),
        n("slider fix", "fix/slider-snap", { ahead: 2, stale: true }),
        n("usage report", "feat/S9U5Eb3-usage-report", {
          ahead: 4,
          children: [n("hub counters", "feat/S9U5Eb3-hub", { ahead: 1 }), n("console tables", "feat/S9U5Eb3-console", { ahead: 2, dirty: true })],
        }),
        n("old spike", "spike/graph-layout", { merged: true, safeToDelete: true }),
        n("abandoned", "feat/old-idea", { stale: true, behind: 41 }),
      ].filter((c) => !REMOVED.has(c.branch)),
    }),
    root,
    stats: { ahead: 0, behind: 0, files: 588, lines: 88100, testLines: 21000 },
  };
}
type DemoDir = { path: string; files: number; lines: number; testLines: number };
type ListFile = { path: string; lines: number; testLines: number; binary?: boolean };
const DEMO_LISTING: Record<string, { dirs: DemoDir[]; files: ListFile[] }> = {
  "": {
    dirs: [
      { path: "apps", files: 210, lines: 31200, testLines: 6100 },
      { path: "packages", files: 340, lines: 52800, testLines: 14900 },
      { path: "docs", files: 38, lines: 4100, testLines: 0 },
    ],
    files: [
      { path: "package.json", lines: 42, testLines: 0 },
      { path: "README.md", lines: 96, testLines: 0 },
      { path: "logo.png", lines: 0, testLines: 0, binary: true },
      { path: ".env", lines: 4, testLines: 0 },
    ],
  },
  apps: {
    dirs: [
      { path: "apps/console", files: 190, lines: 28000, testLines: 5600 },
      { path: "apps/desktop", files: 20, lines: 3200, testLines: 500 },
    ],
    files: [
      { path: "apps/README.md", lines: 20, testLines: 0 },
      { path: "apps/big-generated.ts", lines: 40000, testLines: 0 },
    ],
  },
  packages: {
    dirs: [
      { path: "packages/hubd", files: 120, lines: 21000, testLines: 6200 },
      { path: "packages/protocol", files: 60, lines: 7800, testLines: 2100 },
      { path: "packages/client", files: 50, lines: 6100, testLines: 1500 },
    ],
    files: [],
  },
  docs: {
    dirs: [],
    files: [
      { path: "docs/releases.md", lines: 180, testLines: 0 },
      { path: "docs/architecture.md", lines: 240, testLines: 0 },
    ],
  },
};
/** Accepts "", ".", "/", "apps", "apps/", "/apps" and absolute-root forms. */
const SNAP_LISTING: Record<string, { dirs: DemoDir[]; files: ListFile[] }> = {
  "": {
    dirs: [
      { path: "mobile", files: 120, lines: 18400, testLines: 3100 },
      { path: "server", files: 80, lines: 12600, testLines: 2800 },
    ],
    files: [
      { path: "package.json", lines: 30, testLines: 0 },
      { path: "README.md", lines: 60, testLines: 0 },
    ],
  },
  mobile: { dirs: [{ path: "mobile/app", files: 90, lines: 14000, testLines: 2400 }], files: [{ path: "mobile/app.json", lines: 40, testLines: 0 }] },
  server: {
    dirs: [],
    files: [
      { path: "server/index.ts", lines: 300, testLines: 0 },
      { path: "server/routes.ts", lines: 900, testLines: 120 },
    ],
  },
};
export const demoListing = (dir: string, root = "") =>
  (root.includes("orchard") ? SNAP_LISTING : DEMO_LISTING)[dir.replace(/^\.?\/+|\/+$/g, "").replace(/^\.$/, "")] ?? { dirs: [], files: [] };
const DEMO_FILES: Record<string, string> = {
  "packages/protocol/src/workspace-api.ts":
    'import { z } from "zod";\n\nexport const WorkspaceFileResponseSchema = z.object({\n  path: z.string(),\n  size: z.number(),\n  binary: z.boolean(),\n  truncated: z.boolean(),\n  content: z.string().optional(),\n});\n',
  "README.md": "# Wolfpack\n\nA pack of wolves working on your code.\n\n- hubd: the hub\n- console: the web UI\n",
  "package.json": '{\n  "name": "wolfpack",\n  "private": true,\n  "scripts": { "build": "turbo run build" }\n}\n',
  "docs/releases.md": "# Releases\n\nThe owner merges every PR.\n",
};
export function demoFile(path: string): { path: string; size: number; binary: boolean; truncated: boolean; content?: string } {
  if (path === ".env") throw Object.assign(new Error("hidden for safety"), { status: 403, reason: "denied" });
  if (path === "apps/big-generated.ts") {
    const c = Array.from({ length: 2000 }, (_, i) => `export const row${i} = ${i};`).join("\n");
    return { path, size: 2_400_000, binary: false, truncated: true, content: c };
  }
  if (path === "logo.png") return { path, size: 48211, binary: true, truncated: false };
  const content = DEMO_FILES[path];
  return content === undefined
    ? { path, size: 60, binary: false, truncated: false, content: `// ${path}\n// (demo content)\nexport {};\n` }
    : { path, size: content.length, binary: false, truncated: false, content };
}

/** Demo cleanup and rebuild: two removable worktrees and one refused as dirty; a three-step plan with one key; a fake job over about 8 s; the second plan fetch of orchard changes its digest once. */
export function demoOps() {
  const gone = new Set<string>();
  const bumped = new Set<string>();
  const rev: Record<string, number> = {};
  let applied = false;
  const aborted = new Set<string>();
  const jobs = new Map<string, number>();
  let jobSeq = 0;
  const fail = (status: number, code: string, details?: Record<string, unknown>) => Object.assign(new Error(code), { status, code, details });
  const wait = <T>(v: () => T): Promise<T> =>
    new Promise((ok, no) =>
      setTimeout(() => {
        try {
          ok(v());
        } catch (e) {
          no(e);
        }
      }, 150),
    );
  const digestOf = (root: string) => `a1b2c3d4e5f6${String(rev[root] ?? 0).padStart(4, "0")}`;
  return {
    cleanupPlan: (_w: string, root: string) =>
      wait(() => ({
        token: "demo-token",
        expiresAt: Date.now() + 60_000,
        items: [
          {
            path: `${root}/.worktrees/old-spike`,
            branch: "spike/graph-layout",
            kind: "worktree",
            action: "remove-worktree+branch" as const,
            reasons: ["merged into the base", "no uncommitted changes"],
          },
          {
            path: `${root}/.worktrees/slider-fix`,
            branch: "fix/slider-snap",
            kind: "worktree",
            action: "remove-worktree" as const,
            reasons: ["no changes for 30 days", "no uncommitted changes"],
          },
          {
            path: `${root}/.worktrees/kb-loop`,
            branch: "feat/g6G5KJb-kb-loop-measurement",
            kind: "worktree",
            action: "report-only" as const,
            reasons: ["dirty: 3 files have uncommitted changes"],
          },
        ].filter((i) => !gone.has(i.path)),
      })),
    cleanupApply: (_w: string, _r: string, token: string, paths: string[]) =>
      wait(() => {
        if (token !== "demo-token") throw fail(409, "preview_stale");
        applied = true;
        return {
          results: paths.map((path) => {
            const full = path.endsWith("old-spike");
            gone.add(path);
            if (full) REMOVED.add("spike/graph-layout");
            return {
              path,
              branch: full ? "spike/graph-layout" : "fix/slider-snap",
              ok: true,
              outcome: (full ? "removed" : "partial") as "partial" | "removed",
              removedWorktree: true,
              removedBranch: full,
              ...(full ? {} : { reason: "branch kept: not merged" }),
            };
          }),
        };
      }),
    rebuildPlan: (_w: string, root: string) =>
      wait(() => {
        void applied;
        return {
          manifest: {
            name: root.includes("orchard") ? "orchard" : "wolfpack",
            origin: "git@github.com:demo/workspace.git",
            base: "wolf/demo",
            setup: [
              { name: "install", run: ["pnpm", "install", "--frozen-lockfile"], timeoutSec: 600 },
              { name: "build packages", run: ["pnpm", "build:packages"], timeoutSec: 900 },
              {
                name: "codegen",
                run: ["node", "scripts/gen.mjs", "--all", "--out", "packages/protocol/generated/very/long/path/that/keeps/going/to/prove/wrapping"],
                timeoutSec: 120,
              },
            ],
            env: ["ANTHROPIC_API_KEY"],
          },
          digest: digestOf(root),
          manifestRef: "pack@a1b2c3d",
          targetDir: `${root}-rebuild`,
          warnings: [],
        };
      }),
    rebuild: (_w: string, root: string, digest: string) =>
      wait(() => {
        // The first start of the wolfpack rebuild always finds the manifest changed (once per page load); the re-fetched plan then starts normally.
        if (!root.includes("orchard") && !bumped.has(root)) {
          bumped.add(root);
          rev[root] = (rev[root] ?? 0) + 1;
        }
        if (digest !== digestOf(root)) throw fail(409, "preview_stale", { reason: "digest_mismatch" });
        const id = `demo-job-${++jobSeq}`;
        jobs.set(id, Date.now());
        return { jobId: id };
      }),
    rebuildJob: (_w: string, jobId: string) =>
      wait(() => {
        const t0 = jobs.get(jobId);
        if (t0 === undefined) throw fail(404, "not_found");
        if (aborted.has(jobId))
          return {
            jobId,
            state: "aborted" as const,
            targetDir: "/Users/demo/Code/wolfpack-rebuild",
            digest: "a1b2c3d4e5f60789",
            manifestRef: "pack@a1b2c3d",
            startedAt: t0,
          };
        const done = Date.now() - t0 >= 8000;
        return {
          jobId,
          state: (done ? "done" : "running") as "done" | "running",
          targetDir: "/Users/demo/Code/wolfpack-rebuild",
          digest: "a1b2c3d4e5f60789",
          manifestRef: "pack@a1b2c3d",
          startedAt: t0,
          ...(done
            ? {
                result: {
                  ok: true,
                  steps: [
                    { name: "install", ms: 3100, code: 0, timedOut: false, queueMs: 2400 },
                    { name: "build packages", ms: 2200, code: 0, timedOut: false },
                    { name: "codegen", ms: 300, code: 0, timedOut: false },
                  ],
                  cloneMs: 900,
                  checkoutMs: 200,
                  totalMs: 9100,
                  timeToUsableMs: 7600,
                  missingEnv: ["ANTHROPIC_API_KEY"],
                  warnings: [],
                  stale: true,
                },
              }
            : {}),
        };
      }),
    rebuildAbort: (_w: string, jobId: string) =>
      wait(() => {
        aborted.add(jobId);
        return { aborted: true };
      }),
  };
}
