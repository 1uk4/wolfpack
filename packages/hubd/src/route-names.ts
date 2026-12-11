import { V1_ROUTES, type V1Route } from "@wolfpack/protocol";

/**
 * The hub's handler name for each `METHOD /path` of V1_ROUTES (the one route table). Dispatch matches V1_ROUTES; this table only names the
 * handler and says whether the hub answers it itself (`hub: true`) or relays it to the wolf host. `public` routes take no token.
 */
export const HUB_ROUTE_NAMES: Readonly<Record<string, { name: string; hub: boolean; public?: true }>> = {
  "GET /v1/wolves": { name: "listWolves", hub: false },
  "GET /v1/threads": { name: "listThreads", hub: false },
  "POST /v1/threads": { name: "createThread", hub: false },
  "GET /v1/threads/:id/children": { name: "listChildren", hub: false },
  "GET /v1/threads/:id/ledger": { name: "getLedger", hub: false },
  "GET /v1/threads/:id/workspace/status": { name: "getWorkspaceStatus", hub: false },
  "GET /v1/workspaces/:id/branches": { name: "getWorkspaceBranches", hub: false },
  "GET /v1/threads/:id/git": { name: "getThreadGit", hub: false },
  "GET /v1/threads/:id/cost": { name: "getThreadCost", hub: false },
  "GET /v1/threads/:id": { name: "getThread", hub: false },
  "POST /v1/threads/:id/submit": { name: "submit", hub: false },
  "POST /v1/threads/:id/attachments": { name: "uploadAttachment", hub: false },
  "GET /v1/threads/:id/attachments/:attachmentId": { name: "getAttachment", hub: false },
  "POST /v1/threads/:id/cards/:callId/answer": { name: "answerCard", hub: false },
  "POST /v1/threads/:id/cards/:callId/skip": { name: "skipCard", hub: false },
  "GET /v1/threads/:id/cards/:callId": { name: "getCard", hub: false },
  "PUT /v1/threads/:id/cards/:callId/pages/:page/draft": { name: "saveCardPage", hub: false },
  "POST /v1/threads/:id/cards/:callId/submit": { name: "submitCard", hub: false },
  "PUT /v1/threads/:id/cards/:callId/note": { name: "putCardNote", hub: false },
  "POST /v1/threads/:id/cards/:callId/questions/:qid/text": { name: "bindCardText", hub: false },
  "GET /v1/threads/:id/diagrams/:diagramId": { name: "getDiagram", hub: false },
  "GET /v1/wolves/:name/prompts": { name: "listPrompts", hub: false },
  "GET /v1/wolves/:name/prompts/:id": { name: "getPrompt", hub: false },
  "PUT /v1/wolves/:name/prompts/:id": { name: "putPrompt", hub: false },
  "DELETE /v1/wolves/:name/prompts/:id": { name: "resetPrompt", hub: false },
  "GET /v1/wolves/:name/settings": { name: "getWolfSettings", hub: false },
  "PUT /v1/wolves/:name/settings": { name: "putWolfSettings", hub: false },
  "POST /v1/wolves/:name/settings/reveal": { name: "revealWolfSetting", hub: false },
  "POST /v1/wolves/:name/settings/restart": { name: "restartWolf", hub: false },
  "GET /v1/threads/:id/settings": { name: "getThreadSettings", hub: false },
  "PATCH /v1/threads/:id": { name: "patchThread", hub: false },
  "GET /v1/threads/:id/context": { name: "getThreadContext", hub: false },
  "POST /v1/threads/:id/compact": { name: "compactThread", hub: false },
  "DELETE /v1/threads/:id": { name: "removeThread", hub: false },
  "GET /v1/threads/:id/focus": { name: "getThreadFocus", hub: false },
  "POST /v1/threads/:id/archive": { name: "archiveThread", hub: false },
  "GET /v1/wolves/:name/session-sizes": { name: "getSessionSizes", hub: false },
  "PUT /v1/threads/:id/focus": { name: "putThreadFocus", hub: false },
  "DELETE /v1/threads/:id/focus": { name: "deleteThreadFocus", hub: false },
  "GET /v1/wolves/:name/cards": { name: "listCards", hub: false },
  "POST /v1/threads/:id/abort": { name: "abort", hub: false },
  "GET /v1/threads/:id/stream": { name: "streamThread", hub: false },
  "GET /v1/wolves/:name/events": { name: "streamWolfEvents", hub: false },
  "GET /v1/wolves/:name/activity": { name: "streamWolfActivity", hub: false },
  "POST /v1/wolves/:name/work/observations/flush": { name: "flushWorkObservations", hub: false },
  "POST /v1/wolves/:name/work/graduation/busy": { name: "graduationBusy", hub: false },
  "POST /v1/wolves/:name/work/graduation/promote": { name: "graduationPromote", hub: false },
  "POST /v1/wolves/:name/memory/consolidate": { name: "consolidateMemory", hub: false },
  "POST /v1/wolves/:name/memory/promote": { name: "promoteMemory", hub: false },
  "GET /v1/wolves/:name/memory": { name: "getMemoryStatus", hub: false },
  "GET /v1/wolves/:name/memory/settings": { name: "getMemorySettings", hub: false },
  "GET /v1/wolves/:name/memory/plan": { name: "getMemoryPlan", hub: false },
  "PATCH /v1/wolves/:name/memory/settings": { name: "patchMemorySettings", hub: false },
  "GET /v1/wolves/:name/frame-file": { name: "getFrameFile", hub: false },
  "GET /v1/wolves/:name/memory/topics/:id": { name: "getMemoryTopic", hub: false },
  "GET /v1/wolves/:name/memory/observations": { name: "getMemoryObservations", hub: false },
  "GET /v1/wolves/:name/memory/tree": { name: "getMemoryTree", hub: false },
  "GET /v1/wolves/:name/memory/session-topics": { name: "getMemorySessionTopics", hub: false },
  "GET /v1/wolves/:name/memory/status": { name: "hubMemoryStatus", hub: true },
  "GET /v1/wolves/:name/memory/topics": { name: "hubMemoryTopics", hub: true },
  "PUT /v1/wolves/:name/memory/topics/:id/keep-local": { name: "putMemoryKeepLocal", hub: false },
  "GET /v1/wolves/:name/memory/tree/:workId": { name: "getMemoryNodeObservations", hub: false },
  "GET /v1/wolves/:name/work": { name: "listWork", hub: false },
  "GET /v1/wolves/:name/work/:id/record": { name: "getWorkRecord", hub: false },
  "GET /v1/work": { name: "hubListWork", hub: true },
  "GET /v1/work/:id/record": { name: "hubGetWorkRecord", hub: true },
  "POST /v1/contributions": { name: "submitContribution", hub: true },
  "GET /v1/contributions": { name: "hubContributions", hub: true },
  "GET /v1/contributions/receipts": { name: "hubContributionReceipts", hub: true },
  "POST /v1/contributions/check": { name: "hubContributionCheck", hub: true },
  "POST /v1/kb/search": { name: "hubKbSearch", hub: true },
  "POST /v1/kb/match": { name: "hubKbMatch", hub: true },
  "POST /v1/work": { name: "hubCreateWork", hub: true },
  "PATCH /v1/work/:id": { name: "hubPatchWork", hub: true },
  "PATCH /v1/work": { name: "hubPatchWorkBatch", hub: true },
  "POST /v1/work/:id/record": { name: "hubRecordWork", hub: true },
  "DELETE /v1/work/:id": { name: "hubDeleteWork", hub: true },
  "PUT /v1/work/:id/hold": { name: "hubHoldWork", hub: true },
  "DELETE /v1/work/:id/hold": { name: "hubUnholdWork", hub: true },
  "POST /v1/work/:id/graduate": { name: "hubGraduateWork", hub: true },
  "POST /v1/work/:id/observations": { name: "hubPostWorkObservations", hub: true },
  "GET /v1/work/:id/observations": { name: "hubGetWorkObservations", hub: true },
  "POST /v1/work/:id/observations/flush": { name: "hubFlushWorkObservations", hub: true },
  "POST /v1/work/:id/graduation/preview": { name: "hubPreviewGraduation", hub: true },
  "GET /v1/work/:id/graduation": { name: "hubGraduationStatus", hub: true },
  "POST /v1/work/:id/graduation/confirm": { name: "hubConfirmGraduation", hub: true },
  "POST /v1/work/:id/graduation": { name: "hubGraduateWorkNow", hub: true },
  "GET /v1/work/:id/graduation/observations": { name: "hubGraduationObservations", hub: true },
  "POST /v1/work/:id/requests": { name: "hubCreateApproval", hub: true },
  "POST /v1/work/:id/graduate-direct": { name: "hubGraduateDirect", hub: true },
  "GET /v1/work/requests": { name: "hubListApprovals", hub: true },
  "GET /v1/work/requests/:rid": { name: "hubGetApproval", hub: true },
  "POST /v1/work/requests/:rid/approve": { name: "hubApproveApproval", hub: true },
  "POST /v1/work/requests/:rid/reject": { name: "hubRejectApproval", hub: true },
  "POST /v1/work/requests/decide": { name: "hubDecideApprovals", hub: true },
  "GET /v1/work/:id": { name: "hubGetWork", hub: true },
  "POST /v1/kb/commits": { name: "hubKbCommit", hub: true },
  "POST /v1/kb/sections/remove": { name: "hubKbRemoveSection", hub: true },
  "GET /v1/kb/activity": { name: "hubKbActivity", hub: true },
  "POST /v1/admin/kb/rebuild/preview": { name: "hubKbRebuildPreview", hub: true },
  "POST /v1/admin/kb/rebuild/apply": { name: "hubKbRebuildApply", hub: true },
  "POST /v1/admin/kb/rebuild/restore": { name: "hubKbRebuildRestore", hub: true },
  "GET /v1/admin/kb/rebuild/plans": { name: "hubKbRebuildList", hub: true },
  "GET /v1/kb/commits": { name: "hubKbCommitList", hub: true },
  "GET /v1/kb/domains/:domain/changes": { name: "hubKbChanges", hub: true },
  "GET /v1/pack": { name: "hubGetPack", hub: true },
  "PUT /v1/pack": { name: "hubPutPack", hub: true },
  "PATCH /v1/pack": { name: "hubPatchPack", hub: true },
  "GET /v1/machines": { name: "hubListMachines", hub: true },
  "PATCH /v1/machines/:id": { name: "hubPatchMachine", hub: true },
  "GET /v1/wolves/:name": { name: "hubGetWolf", hub: true },
  "POST /v1/wolves": { name: "hubCreateWolf", hub: true },
  "PATCH /v1/wolves/:name": { name: "hubPatchWolf", hub: true },
  "DELETE /v1/wolves/:name": { name: "hubDeleteWolf", hub: true },
  "POST /v1/wolves/:name/retire": { name: "hubRetireWolf", hub: true },
  "GET /v1/presence": { name: "hubPresence", hub: true },
  "GET /v1/pack/health": { name: "hubPackHealth", hub: true },
  "GET /v1/updates": { name: "hubUpdates", hub: true },
  "GET /v1/updates/notes": { name: "hubUpdateNotes", hub: true },
  "PUT /v1/presence/consoles/:id": { name: "hubPutConsolePresence", hub: true },
  "GET /v1/needs-you": { name: "hubNeedsYou", hub: true },
  "GET /v1/models": { name: "hubModels", hub: true },
  "POST /v1/machines/:id/commands": { name: "hubMachineCommand", hub: true },
  "GET /v1/machines/keys": { name: "hubMachineKeys", hub: true },
  "GET /v1/machines/:id/keys": { name: "hubMachineKeysOf", hub: true },
  "GET /v1/kb/domains": { name: "hubKbDomains", hub: true },
  "GET /v1/kb/domains/:domain": { name: "hubKbDomain", hub: true },
  "POST /v1/machines/:id/key/ack": { name: "hubMachineKeyAck", hub: true },
  "GET /v1/machines/:id": { name: "hubGetMachine", hub: true },
  "GET /v1/settings": { name: "hubSettings", hub: true },
  "GET /v1/kb/settings": { name: "hubKbSettings", hub: true },
  "POST /v1/kb/entries/retire": { name: "hubKbRetire", hub: true },
  "POST /v1/hub/maintenance/kb-retire": { name: "hubMaintenanceKbRetire", hub: true },
  "POST /v1/hub/maintenance/rebuild": { name: "hubMaintenanceRebuild", hub: true },
  "POST /v1/kb/entries/move": { name: "hubKbMove", hub: true },
  "POST /v1/kb/entries/delete": { name: "hubKbDelete", hub: true },
  "POST /v1/kb/entries/restore": { name: "hubKbRestore", hub: true },
  "GET /v1/workspaces": { name: "hubListWorkspaces", hub: true },
  "POST /v1/workspaces": { name: "hubCreateWorkspace", hub: true },
  "GET /v1/workspaces/:id": { name: "hubGetWorkspace", hub: true },
  "PATCH /v1/workspaces/:id": { name: "hubPatchWorkspace", hub: true },
  "DELETE /v1/workspaces/:id": { name: "hubDeleteWorkspace", hub: true },
  "PUT /v1/workspaces/:id/shape": { name: "hubPutWorkspaceShape", hub: true },
  "GET /v1/workspaces/:id/instructions": { name: "hubGetWorkspaceInstructions", hub: true },
  "GET /v1/workspaces/:id/instructions/:name": { name: "hubGetWorkspaceDoc", hub: true },
  "PUT /v1/workspaces/:id/instructions/:name": { name: "hubPutWorkspaceDoc", hub: true },
  "DELETE /v1/workspaces/:id/instructions/:name": { name: "hubDeleteWorkspaceDoc", hub: true },
  "GET /v1/workspaces/:id/instructions/:name/revisions": { name: "hubListWorkspaceDocRevisions", hub: true },
  "GET /v1/kb/entries/:id/history": { name: "hubKbHistory", hub: true },
  "PATCH /v1/kb/settings": { name: "hubKbSettingsPatch", hub: true },
  "GET /v1/kb/curation/plan": { name: "hubKbCurationPlan", hub: true },
  "GET /v1/graph": { name: "hubGraph", hub: true },
  "GET /v1/kb/graph": { name: "hubKbGraph", hub: true },
  "GET /v1/kb/entries/:id": { name: "hubKbEntry", hub: true },
  "GET /v1/kb/domains/:domain/manifest": { name: "hubKbManifest", hub: true },
  "POST /v1/kb/domains/:domain/manifest-diff": { name: "hubKbManifestDiff", hub: true },
  "POST /v1/pair": { name: "hubPair", hub: true, public: true },
  "GET /v1/tokens": { name: "hubListDevices", hub: true },
  "DELETE /v1/tokens/:id": { name: "hubRevokeDevice", hub: true },
  "GET /v1/prefs/:key": { name: "hubGetPref", hub: true },
  "PUT /v1/prefs/:key": { name: "hubPutPref", hub: true },
  "GET /v1/graph/positions": { name: "hubGetGraphPositions", hub: true },
  "PUT /v1/graph/positions": { name: "hubPutGraphPositions", hub: true },
  "POST /v1/stt/token": { name: "hubSttToken", hub: true },
  "POST /v1/tokens": { name: "hubIssueToken", hub: true },
  "POST /v1/tokens/:id/gate": { name: "hubGateToken", hub: true },
  "POST /v1/tokens/pairing-codes": { name: "hubMintPairingCode", hub: true },
  "GET /v1/install": { name: "hubInstall", hub: true, public: true },
  "GET /pair": { name: "hubPairPage", hub: true, public: true },
  "GET /v1/events": { name: "hubEvents", hub: true },
  "POST /v1/activity": { name: "hubActivityIngest", hub: true },
  "GET /v1/activity/presence": { name: "hubActivityPresence", hub: true },
  "GET /v1/usage": { name: "hubUsage", hub: true },
  "GET /v1/usage/stats": { name: "hubUsageStats", hub: true },
  "POST /v1/usage": { name: "hubUsagePost", hub: true },
  "GET /v1/activity/history": { name: "hubActivityHistory", hub: true },
  "GET /v1/activity/stats": { name: "hubActivityStats", hub: true },
  "POST /v1/wolves/:name/work/:id/graduate/preview": { name: "previewGraduation", hub: false },
  "POST /v1/wolves/:name/work/:id/graduate/confirm": { name: "confirmGraduation", hub: false },
  "GET /v1/wolves/:name/work/:id/graduate/status": { name: "graduationStatus", hub: false },
  "GET /v1/wolves/:name/work/:id/graduate/observations": { name: "graduationObservations", hub: false },
  "GET /v1/wolves/:name/kb/graph": { name: "getKbGraph", hub: false },
  "GET /v1/wolves/:name/kb/entries/:id": { name: "getKbEntry", hub: false },
  "GET /v1/registry/hosts": { name: "registryListHosts", hub: true },
  "GET /v1/registry/hosts/:name": { name: "registryGetHost", hub: true },
  "POST /v1/registry/hosts": { name: "registryCreateHost", hub: true },
  "PATCH /v1/registry/hosts/:name": { name: "registryUpdateHost", hub: true },
  "DELETE /v1/registry/hosts/:name": { name: "registryDeleteHost", hub: true },
  "GET /v1/registry/wolves": { name: "registryListWolves", hub: true },
  "GET /v1/registry/wolves/:name": { name: "registryGetWolf", hub: true },
  "POST /v1/registry/wolves": { name: "registryCreateWolf", hub: true },
  "PATCH /v1/registry/wolves/:name": { name: "registryUpdateWolf", hub: true },
  "DELETE /v1/registry/wolves/:name": { name: "registryDeleteWolf", hub: true },
  "POST /v1/registry/wolves/:name/retire": { name: "registryRetireWolf", hub: true },
  "GET /v1/registry/domains": { name: "registryListDomains", hub: true },
  "GET /v1/registry/domains/:name": { name: "registryGetDomain", hub: true },
  "POST /v1/registry/domains": { name: "registryCreateDomain", hub: true },
  "PATCH /v1/registry/domains/:name": { name: "registryUpdateDomain", hub: true },
  "DELETE /v1/registry/domains/:name": { name: "registryDeleteDomain", hub: true },
  "GET /v1/registry/subscriptions": { name: "registryListSubscriptions", hub: true },
  "GET /v1/registry/subscriptions/:name": { name: "registryGetSubscription", hub: true },
  "POST /v1/registry/subscriptions": { name: "registryCreateSubscription", hub: true },
  "DELETE /v1/registry/subscriptions/:name": { name: "registryDeleteSubscription", hub: true },
  "DELETE /v1/threads/:id/submissions/:messageId": { name: "withdrawSubmission", hub: false },
  "GET /v1/wolves/:name/system-maps": { name: "listSystemMaps", hub: false },
};

export interface HubRouteMatch {
  name: string;
  route: V1Route & { public?: boolean };
  params: Record<string, string>;
}

/** A literal segment beats a `:param` at the same position (`/v1/machines/keys` before `/v1/machines/:id`). */
const bySpecificity = (a: { segments: string[] }, b: { segments: string[] }): number => {
  for (let i = 0; i < Math.min(a.segments.length, b.segments.length); i++) {
    const pa = a.segments[i]!.startsWith(":"), pb = b.segments[i]!.startsWith(":");
    if (pa !== pb) return pa ? 1 : -1;
  }
  return 0;
};

const compiled = V1_ROUTES.flatMap((route) => {
  const named = HUB_ROUTE_NAMES[`${route.method} ${route.path}`];
  return named ? [{ name: named.name, route: { ...route, ...(named.public ? { public: true } : {}) }, segments: route.path.split("/").filter(Boolean) }] : [];
});

/** Match a request against V1_ROUTES. `undefined` = no such path; `"method"` = the path exists, another method. */
export function matchV1Route(method: string, pathname: string): HubRouteMatch | "method" | undefined {
  const parts = pathname.split("/").filter(Boolean);
  let pathHit = false;
  let best: (typeof compiled)[number] | undefined;
  let bestParams: Record<string, string> = {};
  for (const c of compiled) {
    if (c.segments.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (let i = 0; i < parts.length && ok; i++) {
      const seg = c.segments[i]!;
      if (seg.startsWith(":")) {
        try { params[seg.slice(1)] = decodeURIComponent(parts[i]!); } catch { ok = false; }
      } else ok = seg === parts[i];
    }
    if (!ok) continue;
    pathHit = true;
    if (c.route.method === method && (!best || bySpecificity(c, best) < 0)) { best = c; bestParams = params; }
  }
  if (best) return { name: best.name, route: best.route, params: bestParams };
  return pathHit ? "method" : undefined;
}

/** True when the hub itself serves the named route (not a relay to the wolf host). */
const HUB_NAMES = new Set(Object.values(HUB_ROUTE_NAMES).filter((v) => v.hub).map((v) => v.name));
export const hubServes = (name: string): boolean => HUB_NAMES.has(name);
