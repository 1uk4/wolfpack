import { createV1RouteMatcher } from "@wolfpack/protocol";

/**
 * wolfd's handler (switch case) name for each `METHOD /path` of V1_ROUTES it serves. Dispatch matches V1_ROUTES through the shared
 * matcher; this table only names the case. A route missing here answers 404; `route-names.test.ts` guards the rows.
 */
export const WOLFD_ROUTE_NAMES = {
  "GET /v1/wolves/:name/settings": "getWolfSettings",
  "PUT /v1/wolves/:name/settings": "putWolfSettings",
  "POST /v1/wolves/:name/settings/reveal": "revealWolfSetting",
  "POST /v1/wolves/:name/settings/restart": "restartWolf",
  "GET /v1/wolves/:name/system-maps": "listSystemMaps",
  "GET /v1/wolves/:name/prompts": "listPrompts",
  "GET /v1/wolves/:name/prompts/:id": "getPrompt",
  "PUT /v1/wolves/:name/prompts/:id": "putPrompt",
  "DELETE /v1/wolves/:name/prompts/:id": "resetPrompt",
  "GET /v1/wolves": "listWolves",
  "GET /v1/threads": "listThreads",
  "GET /v1/wolves/:name/cards": "listCards",
  "POST /v1/threads/:id/cards/:callId/answer": "answerCard",
  "GET /v1/threads/:id/cards/:callId": "getCard",
  "PUT /v1/threads/:id/cards/:callId/pages/:page/draft": "saveCardPage",
  "PUT /v1/threads/:id/cards/:callId/note": "putCardNote",
  "POST /v1/threads/:id/cards/:callId/submit": "submitCard",
  "POST /v1/threads/:id/cards/:callId/questions/:qid/text": "bindCardText",
  "POST /v1/threads/:id/cards/:callId/skip": "skipCard",
  "POST /v1/threads": "createThread",
  "GET /v1/threads/:id/settings": "getThreadSettings",
  "PATCH /v1/threads/:id": "patchThread",
  "GET /v1/threads/:id/context": "getThreadContext",
  "POST /v1/threads/:id/compact": "compactThread",
  "POST /v1/threads/:id/archive": "archiveThread",
  "GET /v1/wolves/:name/session-sizes": "getSessionSizes",
  "DELETE /v1/threads/:id": "removeThread",
  "GET /v1/threads/:id/model": "getThreadModel",
  "PUT /v1/threads/:id/model": "putThreadModel",
  "GET /v1/threads/:id/focus": "getThreadFocus",
  "PUT /v1/threads/:id/focus": "putThreadFocus",
  "DELETE /v1/threads/:id/focus": "deleteThreadFocus",
  "GET /v1/threads/:id/children": "listChildren",
  "GET /v1/threads/:id/ledger": "getLedger",
  "GET /v1/threads/:id": "getThread",
  "GET /v1/threads/:id/workspace/status": "getWorkspaceStatus",
  "GET /v1/workspaces/:id/branches": "getWorkspaceBranches",
  "GET /v1/threads/:id/cost": "getThreadCost",
  "GET /v1/threads/:id/git": "getThreadGit",
  "POST /v1/threads/:id/submit": "submit",
  "POST /v1/threads/:id/attachments": "uploadAttachment",
  "GET /v1/threads/:id/attachments/:attachmentId": "getAttachment",
  "GET /v1/threads/:id/diagrams/:diagramId": "getDiagram",
  "DELETE /v1/threads/:id/submissions/:messageId": "withdrawSubmission",
  "POST /v1/threads/:id/abort": "abort",
  "GET /v1/threads/:id/stream": "streamThread",
  "GET /v1/wolves/:name/activity": "streamWolfActivity",
  "GET /v1/wolves/:name/events": "streamWolfEvents",
  "POST /v1/wolves/:name/memory/consolidate": "consolidateMemory",
  "GET /v1/wolves/:name/memory/settings": "getMemorySettings",
  "PATCH /v1/wolves/:name/memory/settings": "patchMemorySettings",
  "GET /v1/wolves/:name/memory/plan": "getMemoryPlan",
  "GET /v1/wolves/:name/memory": "getMemoryStatus",
  "GET /v1/wolves/:name/frame-file": "getFrameFile",
  "GET /v1/wolves/:name/memory/topics/:id": "getMemoryTopic",
  "GET /v1/wolves/:name/memory/observations": "getMemoryObservations",
  "GET /v1/wolves/:name/memory/session-topics": "getMemorySessionTopics",
  "PUT /v1/wolves/:name/memory/topics/:id/keep-local": "putMemoryKeepLocal",
  "GET /v1/wolves/:name/memory/tree": "getMemoryTree",
  "GET /v1/wolves/:name/memory/tree/:workId": "getMemoryNodeObservations",
  "GET /v1/wolves/:name/work": "listWork",
  "GET /v1/wolves/:name/work/:id/record": "getWorkRecord",
  "POST /v1/wolves/:name/work/:id/graduate/preview": "previewGraduation",
  "POST /v1/wolves/:name/work/:id/graduate/confirm": "confirmGraduation",
  "GET /v1/wolves/:name/work/:id/graduate/status": "graduationStatus",
  "GET /v1/wolves/:name/work/:id/graduate/observations": "graduationObservations",
  "GET /v1/wolves/:name/kb/graph": "getKbGraph",
  "GET /v1/wolves/:name/kb/entries/:id": "getKbEntry",
  "POST /v1/wolves/:name/work/observations/flush": "flushWorkObservations",
  "POST /v1/wolves/:name/work/graduation/busy": "graduationBusy",
  "POST /v1/wolves/:name/work/graduation/promote": "graduationPromote",
  "POST /v1/wolves/:name/memory/promote": "promoteMemory",
} as const satisfies Record<string, string>;

export type WolfdRouteName = (typeof WOLFD_ROUTE_NAMES)[keyof typeof WOLFD_ROUTE_NAMES];

const match = createV1RouteMatcher<WolfdRouteName>(WOLFD_ROUTE_NAMES);

/** Match a request against the V1 routes wolfd serves. `undefined` = no such path; `"method"` = the path exists, another method. */
export function matchWolfdRoute(method: string, pathname: string): { name: WolfdRouteName; params: Record<string, string> } | "method" | undefined {
  const m = match(method, pathname);
  return typeof m === "object" ? { name: m.entry, params: m.params } : m;
}
