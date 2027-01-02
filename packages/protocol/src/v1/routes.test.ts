import { describe, expect, it } from "vitest";
import { z } from "zod";
import { V1_ROUTES, V1_ROUTE_KEYS } from "./routes.js";
import { WORK_ROUTE_PERMISSIONS } from "./permissions.js";

// Hand-listed from design 06 §3 (resource map), one line per system. Independent of the table.
const EXPECTED = [
  "GET /healthz",
  // Pack
  "GET /v1/pack",
  "PUT /v1/pack",
  "PATCH /v1/pack",
  // Machines
  "GET /v1/machines",
  "POST /v1/machines",
  "GET /v1/machines/:id",
  "PATCH /v1/machines/:id",
  "DELETE /v1/machines/:id",
  "POST /v1/machines/:id/commands",
  "GET /v1/machines/:id/keys",
  "POST /v1/machines/:id/key/ack",
  "GET /v1/keys",
  "PUT /v1/keys/:slot",
  "DELETE /v1/keys/:slot",
  "GET /v1/pack/key-uses",
  "PUT /v1/pack/key-uses",
  "GET /v1/wolves/:name/connections",
  "POST /v1/wolves/:name/connections",
  "GET /v1/wolves/:name/connections/:id",
  "PUT /v1/wolves/:name/connections/:id/key",
  "POST /v1/wolves/:name/connections/:id/sign-in",
  "POST /v1/wolves/:name/connections/:id/sign-in/finish",
  "POST /v1/wolves/:name/connections/:id/sign-out",
  "DELETE /v1/wolves/:name/connections/:id",
  "PUT /v1/wolves/:name/connections/:id/rules",
  "PUT /v1/wolves/:name/connection-key",
  "GET /v1/wolves/:name/connection-changes",
  "POST /v1/wolves/:name/connection-changes/:changeId/ack",
  "PUT /v1/wolves/:name/connections/:id/status",
  "PUT /v1/wolves/:name/connections/:id/catalogue",
  "GET /v1/wolves/:name/connection-rules",
  "POST /v1/helper/enrol",
  "GET /v1/helper/changes",
  "POST /v1/helper/ack",
  "PUT /v1/helper/status",
  "PUT /v1/helper/catalogue",
  "PUT /v1/helper/ask",
  "GET /v1/google-client",
  "PUT /v1/google-client",
  "DELETE /v1/google-client",
  "POST /v1/wolves/:name/tool-asks",
  "GET /v1/wolves/:name/tool-asks",
  "POST /v1/wolves/:name/tool-asks/:id/claim",
  "POST /v1/wolves/:name/tool-asks/:id/result",
  // Wolves
  "GET /v1/wolves",
  "POST /v1/wolves",
  "GET /v1/wolves/:name",
  "PATCH /v1/wolves/:name",
  "DELETE /v1/wolves/:name",
  "POST /v1/wolves/:name/retire",
  "POST /v1/wolves/:name/settings/restart",
  "GET /v1/wolves/:name/prompts",
  "GET /v1/wolves/:name/system-maps",
  "PUT /v1/wolves/:name/prompts/:id",
  "DELETE /v1/wolves/:name/prompts/:id",
  "GET /v1/pack/skills",
  "GET /v1/pack/skills/:id",
  "PUT /v1/pack/skills/:id",
  "DELETE /v1/pack/skills/:id",
  "GET /v1/pack/skills/:id/revisions",
  "GET /v1/wolves/:name/skills",
  "GET /v1/wolves/:name/skills/:id",
  "PUT /v1/wolves/:name/skills/:id",
  "DELETE /v1/wolves/:name/skills/:id",
  // Workspaces
  "GET /v1/workspaces",
  "POST /v1/workspaces",
  "GET /v1/workspaces/:id",
  "PATCH /v1/workspaces/:id",
  "DELETE /v1/workspaces/:id",
  "PUT /v1/workspaces/:id/shape",
  "GET /v1/workspaces/:id/branches",
  "GET /v1/workspaces/:id/instructions",
  "GET /v1/workspaces/:id/instructions/:name",
  "PUT /v1/workspaces/:id/instructions/:name",
  "DELETE /v1/workspaces/:id/instructions/:name",
  "GET /v1/workspaces/:id/instructions/:name/revisions",
  // Wolf-to-wolf messages (work-wolfpack-5lTvLWP)
  "POST /v1/wolves/:name/messages",
  "GET /v1/messages",
  "POST /v1/messages/:id/send",
  "POST /v1/messages/:id/decline",
  "POST /v1/messages/:id/promote",
  "POST /v1/wolves/:name/messages/inbound",
  "POST /v1/wolves/:name/messages/decided",
  "POST /v1/send",
  "GET /v1/send-keys",
  "POST /v1/send-keys",
  "DELETE /v1/send-keys/:id",
  "POST /v1/wolves/:name/send",
  // Work
  "GET /v1/work",
  "POST /v1/work",
  "PATCH /v1/work",
  "GET /v1/work/:id",
  "PATCH /v1/work/:id",
  "DELETE /v1/work/:id",
  "GET /v1/work/:id/record",
  "POST /v1/work/:id/record",
  "PUT /v1/work/:id/hold",
  "DELETE /v1/work/:id/hold",
  "GET /v1/work/:id/observations",
  "POST /v1/work/:id/observations",
  "POST /v1/work/:id/observations/flush", // F7-8, decision 0069
  "POST /v1/work/:id/loop/runs/:runId/result", // loops: the wolf reports a run (work-wolfpack-lTlf2Is)
  "GET /v1/loops", // loops read routes (work-wolfpack-nqW4zoL)
  "GET /v1/work/:id/loop/runs",
  "POST /v1/work/:id/loop/run",
  "POST /v1/loops/draft", // loops: the wolf drafts a loop for the wizard (work-wolfpack-z13FpiK)
  "POST /v1/work/:id/loop/attention/clear",
  "POST /v1/work/:id/graduation",
  "GET /v1/work/:id/graduation",
  "POST /v1/work/:id/graduation/confirm",
  "POST /v1/work/:id/graduation/preview",
  "GET /v1/work/:id/graduation/observations",
  "POST /v1/work/:id/graduate-direct", // F7-9, decision 0069; graduate-direct work-wolfpack-7RBM8p3

  "POST /v1/work/:id/requests", // F14-3, decision 0042: a wolf files an approval request through the SDK
  "GET /v1/work/requests",
  "POST /v1/work/requests/decide",
  "POST /v1/work/requests/:rid/approve",
  "POST /v1/work/requests/:rid/reject",
  // Threads
  "GET /v1/threads",
  "POST /v1/threads",
  "GET /v1/threads/:id",
  "PATCH /v1/threads/:id",
  "DELETE /v1/threads/:id",
  "GET /v1/threads/:id/model",
  "PUT /v1/threads/:id/model",
  "GET /v1/threads/:id/focus",
  "PUT /v1/threads/:id/focus",
  "DELETE /v1/threads/:id/focus",
  "POST /v1/threads/:id/compact",
  "POST /v1/threads/:id/fresh-start",
  "POST /v1/threads/:id/fresh-start/page",
  "POST /v1/threads/:id/abort",
  "POST /v1/threads/:id/submit",
  "DELETE /v1/threads/:id/submissions/:messageId",
  "POST /v1/threads/:id/cards/:callId/answer",
  "POST /v1/threads/:id/cards/:callId/skip",
  "GET /v1/threads/:id/cards/:callId",
  "PUT /v1/threads/:id/cards/:callId/pages/:page/draft",
  "PUT /v1/threads/:id/cards/:callId/note",
  "POST /v1/threads/:id/cards/:callId/submit",
  "POST /v1/threads/:id/cards/:callId/questions/:qid/text",
  "GET /v1/threads/:id/stream",
  "GET /v1/threads/:id/children",
  "GET /v1/threads/:id/ledger",
  "GET /v1/threads/:id/context",
  "GET /v1/threads/:id/git",
  "GET /v1/threads/:id/cost",
  "GET /v1/threads/:id/cost-split",
  // Presence
  "GET /v1/presence",
  "PUT /v1/presence/consoles/:id",
  "GET /v1/presence/load-history",
  "PUT /v1/presence/watch",
  "DELETE /v1/presence/watch",
  "GET /v1/pack/health",
  "GET /v1/models",
  "GET /v1/needs-you",
  "GET /v1/push",
  "PUT /v1/push/subscription",
  "DELETE /v1/push/subscription",
  "POST /v1/push/active",
  // Graph
  "GET /v1/graph",
  // Activity
  "GET /v1/activity/presence",
  "GET /v1/activity/history",
  // KB
  "GET /v1/kb/entries/:id",
  "GET /v1/kb/graph",
  "GET /v1/kb/commits",
  "POST /v1/kb/match",
  "POST /v1/kb/search",
  "GET /v1/kb/activity",
  "GET /v1/kb/domains",
  "POST /v1/kb/entries/retire",
  "POST /v1/kb/entries/move",
  "POST /v1/kb/entries/delete",
  "POST /v1/kb/entries/restore",
  "GET /v1/kb/entries/:id/history",
  "GET /v1/kb/settings",
  "PATCH /v1/kb/settings",
  "GET /v1/kb/curation/plan",
  // Memory
  "POST /v1/contributions",
  "GET /v1/contributions",
  "PUT /v1/wolves/:name/drain",
  "GET /v1/wolves/:name/drain",
  "DELETE /v1/wolves/:name/drain",
  "GET /v1/wolves/:name/memory/status",
  "GET /v1/wolves/:name/memory/topics",
  "GET /v1/wolves/:name/memory/observations",
  "GET /v1/wolves/:name/memory/settings",
  "PATCH /v1/wolves/:name/memory/settings",
  "GET /v1/wolves/:name/memory/plan",
  "POST /v1/wolves/:name/memory/consolidate",
  "POST /v1/wolves/:name/memory/promote",
  "GET /v1/wolves/:name/memory/topics/:id",
  "PUT /v1/wolves/:name/memory/topics/:id/keep-local",
  "GET /v1/wolves/:name/memory/tree",
  "GET /v1/wolves/:name/memory/tree/:workId", // F17-7
  // Usage, events, settings, updates
  "GET /v1/usage",
  "GET /v1/usage/stats",
  "POST /v1/usage",
  "GET /v1/limits",
  "POST /v1/limits",
  "GET /v1/events",
  "GET /v1/settings",
  "GET /v1/prefs/:key",
  "PUT /v1/prefs/:key",
  "GET /v1/graph/positions",
  "PUT /v1/graph/positions",
  "GET /v1/updates",
  "GET /v1/updates/notes",
  // Identity
  "POST /v1/hub/maintenance/kb-retire",
  "POST /v1/hub/maintenance/rebuild", // F18-15, decision 0003
  // The loose routes (`loose`): what hubd answers, in its own handlers or relayed to the wolf host.
  "GET /v1/threads/:id/workspace/status",
  "POST /v1/threads/:id/attachments",
  "GET /v1/threads/:id/attachments/:attachmentId",
  "GET /v1/threads/:id/diagrams/:diagramId",
  "GET /v1/wolves/:name/prompts/:id",
  "GET /v1/wolves/:name/settings",
  "PUT /v1/wolves/:name/settings",
  "POST /v1/wolves/:name/settings/reveal",
  "GET /v1/threads/:id/settings",
  "POST /v1/threads/:id/archive",
  "GET /v1/wolves/:name/session-sizes",
  "GET /v1/wolves/:name/usage",
  "GET /v1/wolves/:name/limits",
  "GET /v1/wolves/:name/cards",
  "GET /v1/wolves/:name/events",
  "GET /v1/wolves/:name/activity",
  "POST /v1/wolves/:name/work/observations/flush",
  "POST /v1/wolves/:name/work/graduation/busy",
  "POST /v1/wolves/:name/loops/run",
  "POST /v1/wolves/:name/loops/draft",
  "POST /v1/wolves/:name/work/graduation/promote",
  "GET /v1/wolves/:name/memory",
  "GET /v1/wolves/:name/frame-file",
  "GET /v1/wolves/:name/memory/session-topics",
  "GET /v1/wolves/:name/work",
  "GET /v1/wolves/:name/work/:id/record",
  "GET /v1/contributions/receipts",
  "POST /v1/contributions/check",
  "POST /v1/work/:id/graduate",
  "GET /v1/work/requests/:rid",
  "POST /v1/kb/commits",
  "POST /v1/kb/sections/remove",
  "POST /v1/admin/kb/rebuild/preview",
  "POST /v1/admin/kb/rebuild/apply",
  "POST /v1/admin/kb/rebuild/restore",
  "GET /v1/admin/kb/rebuild/plans",
  "GET /v1/kb/domains/:domain/changes",
  "GET /v1/machines/keys",
  "GET /v1/kb/domains/:domain",
  "GET /v1/kb/usage/:domain",
  "GET /v1/kb/domains/:domain/manifest",
  "POST /v1/kb/domains/:domain/manifest-diff",
  "POST /v1/tokens",
  "POST /v1/tokens/:id/gate",
  "GET /v1/install",
  "GET /pair",
  "POST /v1/activity",
  "GET /v1/activity/stats",
  "POST /v1/wolves/:name/work/:id/graduate/preview",
  "POST /v1/wolves/:name/work/:id/graduate/confirm",
  "GET /v1/wolves/:name/work/:id/graduate/status",
  "GET /v1/wolves/:name/work/:id/graduate/observations",
  "GET /v1/wolves/:name/kb/graph",
  "GET /v1/wolves/:name/kb/entries/:id",
  // Workspace API (live change sets, ops, events): relayed to the wolf host.
  "GET /v1/wolves/:name/workspace/tree",
  "GET /v1/threads/:id/changes",
  "GET /v1/threads/:id/changes/:setId",
  "GET /v1/wolves/:name/workspace/base-diff",
  "GET /v1/wolves/:name/workspace/diff",
  "GET /v1/wolves/:name/workspace/listing",
  "GET /v1/wolves/:name/workspace/file",
  "GET /v1/wolves/:name/workspace/events",
  "POST /v1/wolves/:name/workspace/cleanup/plan",
  "POST /v1/wolves/:name/workspace/cleanup/apply",
  "POST /v1/wolves/:name/workspace/rebuild/plan",
  "POST /v1/wolves/:name/workspace/rebuild",
  "GET /v1/wolves/:name/workspace/rebuild/:jobId",
  "DELETE /v1/wolves/:name/workspace/rebuild/:jobId",
  "POST /v1/pair",
  "POST /v1/stt/token",
  "GET /v1/tokens",
  "DELETE /v1/tokens/:id",
  "POST /v1/tokens/pairing-codes",
  "GET /v1/registry/instances", // workspace instance registry (work-wolfpack-RjZ5hXG)
];

/** True when no unknown key can pass: every object reachable at the top (through unions and intersections) is strict. */
function strictTop(s: z.ZodType): boolean {
  const def = (s as unknown as { _zod: { def: Record<string, unknown> & { type: string } } })._zod.def;
  switch (def.type) {
    case "object":
      return (def.catchall as { _zod: { def: { type: string } } } | undefined)?._zod.def.type === "never";
    case "union":
      return (def.options as z.ZodType[]).every(strictTop);
    case "intersection":
      return strictTop(def.left as z.ZodType) && strictTop(def.right as z.ZodType);
    case "pipe":
      return strictTop(def.in as z.ZodType);
    default:
      return true; // arrays, records, primitives
  }
}

describe("v1 route table", () => {
  it("covers exactly the 06 §3 map, with no duplicate method and path", () => {
    expect([...V1_ROUTE_KEYS].sort()).toEqual([...EXPECTED].sort());
    expect(new Set(V1_ROUTE_KEYS).size).toBe(V1_ROUTE_KEYS.length);
  });

  it("puts everything under /v1 except /healthz, and exempts only /healthz, /pair, /v1/install and /v1/pair from auth", () => {
    for (const r of V1_ROUTES) expect(r.path === "/healthz" || r.path === "/pair" || r.path.startsWith("/v1/")).toBe(true);
    expect(
      V1_ROUTES.filter((r) => r.authExempt)
        .map((r) => r.path)
        .sort(),
    ).toEqual(["/healthz", "/pair", "/v1/install", "/v1/pair"]);
    expect(V1_ROUTES.find((r) => r.path === "/v1/pair")!.errors).not.toContain("forbidden");
  });

  it("accepts no unknown fields in any params, query, body or response", () => {
    const bad = V1_ROUTES.flatMap((r) =>
      (
        [
          ["params", r.params],
          ["query", r.query],
          ["body", r.body],
          ["response", r.response],
        ] as const
      )
        .filter(([, s]) => s && !strictTop(s))
        .map(([w]) => `${r.method} ${r.path} ${w}`)
        // Deliberate: wolfd's consolidate answer (counts | {jobId}) is passed through, so a new wolfd field must not break it.
        .filter((k) => k !== "POST /v1/wolves/:name/memory/consolidate response"),
    );
    expect(bad).toEqual([]);
  });

  it("pages every collection route and takes its limit and cursor", () => {
    const page = (r: (typeof V1_ROUTES)[number]) => r.response!.safeParse({ items: [], next: null }).success;
    for (const key of ["GET /v1/work", "GET /v1/threads", "GET /v1/wolves", "GET /v1/tokens", "GET /v1/usage"]) {
      const r = V1_ROUTES.find((x) => `${x.method} ${x.path}` === key)!;
      expect(page(r)).toBe(true);
      expect(r.query!.safeParse({ limit: 501 }).success).toBe(false);
    }
  });

  it("PATCH /v1/threads/:id accepts a body of only closed (close and reopen)", () => {
    const body = V1_ROUTES.find((x) => `${x.method} ${x.path}` === "PATCH /v1/threads/:id")!.body!;
    expect(body.safeParse({ closed: true }).success).toBe(true);
    expect(body.safeParse({ closed: false }).success).toBe(true);
    expect(body.safeParse({ closed: true, tier: "main" }).success).toBe(true);
    expect(body.safeParse({}).success).toBe(false);
  });

  it("consolidate answers either the counts (200) or the background job (202 {jobId})", () => {
    const res = V1_ROUTES.find((x) => `${x.method} ${x.path}` === "POST /v1/wolves/:name/memory/consolidate")!.response!;
    expect(res.safeParse({ jobId: "j1" }).success).toBe(true);
    // An extra wolfd field must not break the answer; `jobId` tells the shapes apart.
    expect(res.safeParse({ jobId: "j1", extra: 1 }).success).toBe(true);
    expect(res.safeParse({ observationsProcessed: 1, topicsCreated: 0, topicsMerged: 0, topicsSkipped: 0, claimsSubmitted: 0, topicIds: [] }).success).toBe(
      true,
    );
  });

  it("gives every work route its permission and no other route one", () => {
    const perm = (key: string) => V1_ROUTES.find((r) => `${r.method} ${r.path}` === key)?.permission;
    expect(perm("GET /v1/work")).toBe("work.read");
    expect(perm("POST /v1/work")).toBe("work.create");
    expect(perm("PUT /v1/work/:id/hold")).toBe("work.start");
    expect(perm("GET /v1/pack")).toBeUndefined();
    expect(V1_ROUTES.filter((r) => r.permission).length).toBe(Object.keys(WORK_ROUTE_PERMISSIONS).length);
  });
});

describe("list responses", () => {
  it("every GET route answering {items} also declares next, since the client adds next: null to one-page lists", () => {
    const lists = V1_ROUTES.filter((r) => {
      if (r.method !== "GET" || !r.response) return false;
      const shape = (r.response as { shape?: Record<string, unknown> }).shape;
      return shape !== undefined && "items" in shape;
    });
    expect(lists.length).toBeGreaterThan(0); // not vacuous
    const missing = lists.filter((r) => !("next" in (r.response as unknown as { shape: object }).shape)).map((r) => `${r.method} ${r.path}`);
    expect(missing).toEqual([]);
  });
});
