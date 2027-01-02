/**
 * Token scope enforcement (F5-6, decision 0016). ONE check point: the dispatch calls requireRouteScope before any handler runs.
 * DEFAULT DENY: a route that is neither in ROUTE_SCOPES nor in HANDLER_CHECKED (nor public) is refused with 403, so a new route
 * must be classified here before any token can call it.
 *
 * Scopes: owner (an owner-flagged console/browser token), device (any other console/browser token), wolf:<name>@<machine>,
 * machine:<id>. A legacy host-scoped worker token reads as machine:<hostId> until F18 retires it.
 */
import { scopeRefusal, type ParsedTokenScope } from "@wolfpack/protocol";
import { HUB_ROUTE_NAMES, hubServes } from "../../server/route-names.js";
import { HubError } from "../../server/errors.js";

export type ScopeKind = ParsedTokenScope["kind"];

const READERS: ScopeKind[] = ["owner", "device", "machine", "wolf"];
const OWNER: ScopeKind[] = ["owner"];
const DEVICE_UP: ScopeKind[] = ["owner", "device"];
const DEVICE_WOLF: ScopeKind[] = ["owner", "device", "wolf"]; // pure reads a wolf token may make (F14-5)
const OWNER_WOLF: ScopeKind[] = ["owner", "wolf"];

/** Route name -> the scope kinds allowed to call it. Pack, machine and wolf reads: everyone paired; pack, machine, wolf and token writes: the owner. */
export const ROUTE_SCOPES: Record<string, ScopeKind[]> = {
  hubListConnections: OWNER,
  hubCreateConnection: OWNER,
  hubGetConnection: OWNER,
  hubReplaceConnectionKey: OWNER,
  hubStartConnectionSignIn: OWNER,
  hubFinishConnectionSignIn: OWNER,
  hubSignOutConnection: OWNER,
  hubDeleteConnection: OWNER,
  hubPutConnectionRules: OWNER,
  hubGetGoogleClient: OWNER,
  hubPutGoogleClient: OWNER,
  hubDeleteGoogleClient: OWNER,
  hubPutConnectionKey: ["machine", "wolf"],
  hubListConnectionChanges: ["machine", "wolf"],
  hubAckConnectionChange: ["machine", "wolf"],
  hubPutConnectionStatus: ["machine", "wolf"],
  hubPutConnectionCatalogue: ["machine", "wolf"],
  hubConnectionRules: ["machine", "wolf"],
  hubFileToolAsk: ["machine", "wolf"],
  hubListToolAsks: ["machine", "wolf"],
  hubClaimToolAsk: ["machine", "wolf"],
  hubToolAskResult: ["machine", "wolf"],
  hubGetPack: READERS,
  hubListMachines: READERS,
  hubGetMachine: READERS,
  hubGetWolf: READERS,
  hubPresence: READERS, // pack-wide for every paired scope, by design
  hubUpdates: READERS, // versions and the newer release; no work ids
  hubUpdateNotes: READERS, // public release notes, fetched by the hub and cached
  hubModels: READERS, // the plain list is static; ?wolf=/?machine= reveal key presence and transport, so the handler allows the owner, a device token (the console) or a wolf/machine asking about its own host
  hubNeedsYou: READERS, // owner check inside the handler; other scopes see only what they can read (decision 0072)
  hubPackHealth: READERS, // the same presence store graded; names and states only, no work ids
  hubPutConsolePresence: ["owner", "device"], // the handler keeps the tokenId binding
  hubGetLoadHistory: ["owner", "device"],
  hubPutPresenceWatch: ["owner", "device"], // a console lease, keyed by its token
  hubGetPush: ["owner", "device"],
  hubPutPushSubscription: ["owner", "device"],
  hubDeletePushSubscription: ["owner", "device"],
  hubPostPushActive: ["owner", "device"],
  hubDeletePresenceWatch: ["owner", "device"],
  hubListPackSkills: READERS, // every wolf loads them
  hubGetPackSkill: READERS,
  hubListPackSkillRevisions: READERS,
  hubPutPackSkill: OWNER, // owner only (the handler also needs an owner device)
  hubDeletePackSkill: OWNER,
  hubListWorkspaces: READERS,
  hubGetWorkspace: READERS,
  hubGetWorkspaceInstructions: READERS, // 0119: hub-held instructions and standards, readable like the shape
  hubGetWorkspaceDoc: READERS,
  hubListWorkspaceDocRevisions: READERS,
  hubPutWorkspaceDoc: OWNER, // owner only (the handler also needs an owner device)
  hubDeleteWorkspaceDoc: OWNER,
  hubCreateWorkspace: OWNER, // F6-4: the handler also needs an owner device
  hubPatchWorkspace: OWNER, // label, color and the hub-owned gates (roles are derived from pack.yaml, not settable)
  hubDeleteWorkspace: OWNER,
  hubPutWorkspaceShape: OWNER, // a shape push
  hubListMessages: OWNER, // wolf messages: the owner reads and decides them (handlers: ownerCaller)
  hubSendMessage: OWNER,
  hubDeclineMessage: OWNER,
  hubListSendKeys: OWNER,
  hubCreateSendKey: OWNER,
  hubDeleteSendKey: OWNER,
  hubPutPack: OWNER,
  hubPatchPack: OWNER,
  hubPatchMachine: OWNER,
  hubCreateMachine: OWNER,
  hubDeleteMachine: OWNER,
  hubCreateWolf: OWNER,
  hubPatchWolf: OWNER,
  hubDeleteWolf: OWNER,
  hubRetireWolf: OWNER,
  hubIssueToken: OWNER,
  hubGateToken: OWNER,
  // Console and browser tokens only: the handlers already refuse a worker-kind token (deviceCaller, ownerCaller or an operator actor), and a
  // wolf or machine token is a worker-kind token. Classified here so the dispatch refuses them whatever a handler does later.
  hubActivityPresence: DEVICE_UP,
  hubActivityStats: DEVICE_WOLF,
  hubGetPref: DEVICE_UP,
  hubPutPref: DEVICE_UP,
  hubGetGraphPositions: DEVICE_UP,
  hubPutGraphPositions: DEVICE_UP,
  hubSttToken: DEVICE_UP,
  hubGetKeyUses: DEVICE_UP,
  hubPutKeyUses: DEVICE_UP,
  hubKbActivity: DEVICE_WOLF,
  hubKbRebuildPreview: DEVICE_UP,
  hubKbRebuildApply: DEVICE_UP,
  hubKbRebuildRestore: DEVICE_UP,
  hubKbRebuildList: DEVICE_UP,
  hubKbRemoveSection: DEVICE_UP,
  // F8 KB settings, curation plan and owner management (handlers: deviceCaller / ownerCaller)
  hubKbSettings: DEVICE_UP,
  hubKbCurationPlan: DEVICE_UP,
  hubKbSettingsPatch: OWNER,
  hubFlushWorkObservations: OWNER, // F7-8 (the handler also needs an owner device)
  hubKbRetire: OWNER,
  hubMaintenanceKbRetire: OWNER,
  hubMaintenanceRebuild: OWNER,
  hubKbMove: OWNER,
  hubKbDelete: OWNER,
  hubKbRestore: OWNER,
  hubKbHistory: OWNER_WOLF,
  // a wolf's own skills, relayed to its host: writes are the owner's (work-wolfpack-1bFhZVj)
  putSkill: OWNER,
  deleteSkill: OWNER,
  // the same for a wolf's prompts and settings (work-wolfpack-hK7Q3FY)
  putPrompt: OWNER,
  resetPrompt: OWNER,
  putWolfSettings: OWNER,
  revealWolfSetting: OWNER,
  restartWolf: OWNER,
  patchMemorySettings: OWNER,
  putLocalKey: OWNER,
  deleteLocalKey: OWNER,
  graduationPromote: OWNER,
  previewGraduation: OWNER,
  confirmGraduation: OWNER,
  wolfMessageInbound: OWNER, // these three the relay refuses for the owner too
  wolfMessageDecided: OWNER,
  wolfSendInbound: OWNER,
  consolidateMemory: DEVICE_UP,
  promoteMemory: DEVICE_UP,
  flushWorkObservations: OWNER,
  wolfDrain: OWNER,
  wolfDrainCancel: OWNER,
  graduationBusy: DEVICE_UP,
  wolfLoopRun: DEVICE_UP,
  wolfLoopDraft: DEVICE_UP,
  // F10 usage reads (handlers: deviceCaller)
  hubUsage: DEVICE_WOLF,
  hubUsageStats: DEVICE_WOLF,
  hubLimits: DEVICE_WOLF,
  hubLimitsPost: ["machine"],
  hubListDevices: DEVICE_UP,
  hubMachineKeys: DEVICE_UP,
  hubMachineKeysOf: DEVICE_UP,
  hubMemoryStatus: DEVICE_UP,
  hubMemoryTopics: DEVICE_UP,
  hubKbDomains: DEVICE_UP,
  hubKbDomain: DEVICE_UP,
  hubKbUsage: DEVICE_UP,
  hubMintPairingCode: DEVICE_UP,
  hubRevokeDevice: DEVICE_UP,
  hubSettings: DEVICE_UP,
  // F15 thread relay (/v1/threads/*, served through the link): reads (a wolf token may read), then writes (console and browser tokens only)
  // streamWorkspaceEvents: wolf tokens may receive workspace.rebuild progress frames (jobId, phase, redacted step names; no env values or output) - deliberate.
  listThreads: DEVICE_WOLF,
  listChildren: DEVICE_WOLF,
  getLedger: DEVICE_WOLF,
  getWorkspaceStatus: DEVICE_WOLF,
  getWorkspaceBranches: DEVICE_WOLF,
  getWorkspaceTree: DEVICE_WOLF,
  getThreadChanges: DEVICE_WOLF,
  getThreadChangeSet: DEVICE_WOLF,
  getWorkspaceBaseDiff: DEVICE_WOLF,
  streamWorkspaceEvents: DEVICE_WOLF,
  getThreadGit: DEVICE_WOLF,
  getThreadCost: DEVICE_WOLF,
  getThreadCostSplit: DEVICE_WOLF,
  getThread: DEVICE_WOLF,
  getAttachment: DEVICE_WOLF,
  getDiagram: DEVICE_WOLF,
  getThreadSettings: DEVICE_WOLF,
  getThreadContext: DEVICE_WOLF,
  getThreadFocus: DEVICE_WOLF,
  getThreadModel: DEVICE_WOLF,
  getCard: DEVICE_WOLF,
  // file text, diffs and directory listings (file names) can be sensitive: console and browser tokens only (a wolf token reads the metadata routes above)
  getWorkspaceDiff: DEVICE_UP,
  getWorkspaceFile: DEVICE_UP,
  getWorkspaceListing: DEVICE_UP,
  workspaceCleanupPlan: DEVICE_UP,
  workspaceCleanupApply: DEVICE_UP,
  workspaceRebuildPlan: DEVICE_UP,
  workspaceRebuildStart: DEVICE_UP,
  getWorkspaceRebuild: DEVICE_UP,
  abortWorkspaceRebuild: DEVICE_UP,
  streamThread: DEVICE_WOLF,
  createThread: DEVICE_UP,
  submit: DEVICE_UP,
  uploadAttachment: DEVICE_UP,
  answerCard: DEVICE_UP,
  skipCard: DEVICE_UP,
  saveCardPage: DEVICE_UP,
  submitCard: DEVICE_UP,
  putCardNote: DEVICE_UP,
  bindCardText: DEVICE_UP,
  patchThread: DEVICE_UP,
  compactThread: DEVICE_UP,
  freshStartThread: DEVICE_UP,
  freshStartPage: DEVICE_UP,
  removeThread: DEVICE_UP,
  archiveThread: DEVICE_UP,
  putThreadFocus: DEVICE_UP,
  putThreadModel: DEVICE_UP,
  deleteThreadFocus: DEVICE_UP,
  abort: DEVICE_UP,
  withdrawSubmission: DEVICE_UP,
  // F17-7: the one memory write the console makes through the relay besides consolidate and promote; the memory GETs stay open to every paired scope
  putMemoryKeepLocal: DEVICE_UP,
  getMemoryTree: DEVICE_UP,
  getMemoryNodeObservations: DEVICE_UP, // memory tree reads: console and browser tokens only
};

/**
 * Relayed routes that also need an owner DEVICE. The hub relay has no handler of its own to call ownerCaller, so this is a second layer behind
 * ROUTE_SCOPES (which already reads a cleared owner flag as "device"): the owner flag itself is checked (work-wolfpack-1bFhZVj). Add a relayed owner write here.
 */
export const OWNER_DEVICE_RELAY_ROUTES: ReadonlySet<string> = new Set([
  "putSkill",
  "deleteSkill",
  "putPrompt",
  "resetPrompt",
  "putWolfSettings",
  "revealWolfSetting",
  "restartWolf",
  "patchMemorySettings",
  "putLocalKey",
  "deleteLocalKey",
  "graduationPromote",
  "previewGraduation",
  "confirmGraduation",
  "flushWorkObservations",
  "wolfDrain",
  "wolfDrainCancel",
]);

/**
 * Wolf-token verb table (F14-5). EVERY non-public hub route has an entry: `allow` (a wolf token reaches the handler, which still makes it act as
 * itself: wolfActorFor, assignee rules) or `owner-only` (a wolf token gets 403 naming the action). A wolf token is never given more than the
 * route's ROUTE_SCOPES / handler checks allow; this table only adds refusals. The console talks to the hub with an owner console token, so it is
 * unaffected.
 */
export const WOLF_VERBS: Record<string, "allow" | "owner-only"> = {
  // approval decisions, gate and token actions
  hubApproveApproval: "owner-only",
  hubDecideApprovals: "owner-only",
  hubRejectApproval: "owner-only",
  hubListApprovals: "owner-only",
  hubListMessages: "owner-only",
  hubListSendKeys: "owner-only",
  hubCreateSendKey: "owner-only",
  hubDeleteSendKey: "owner-only",
  hubSendMessage: "owner-only",
  hubDeclineMessage: "owner-only",
  hubIssueToken: "owner-only",
  hubGateToken: "owner-only",
  hubMintPairingCode: "owner-only",
  hubRevokeDevice: "owner-only",
  hubListDevices: "owner-only",
  hubListConnections: "owner-only",
  hubCreateConnection: "owner-only",
  hubGetConnection: "owner-only",
  hubReplaceConnectionKey: "owner-only",
  hubStartConnectionSignIn: "owner-only",
  hubFinishConnectionSignIn: "owner-only",
  hubSignOutConnection: "owner-only",
  hubDeleteConnection: "owner-only",
  hubPutConnectionRules: "owner-only",
  hubGetGoogleClient: "owner-only",
  hubPutGoogleClient: "owner-only",
  hubDeleteGoogleClient: "owner-only",
  hubPutConnectionKey: "allow",
  hubListConnectionChanges: "allow",
  hubAckConnectionChange: "allow",
  hubPutConnectionStatus: "allow",
  hubPutConnectionCatalogue: "allow",
  hubConnectionRules: "allow",
  hubFileToolAsk: "allow",
  hubListToolAsks: "allow",
  hubClaimToolAsk: "allow",
  hubToolAskResult: "allow",
  // pack edits
  hubPutPack: "owner-only",
  hubPatchPack: "owner-only",
  hubPatchMachine: "owner-only",
  hubCreateMachine: "owner-only",
  hubDeleteMachine: "owner-only",
  hubCreateWolf: "owner-only",
  hubPatchWolf: "owner-only",
  hubDeleteWolf: "owner-only",
  hubRetireWolf: "owner-only",
  // workspace writes, observation flush
  hubCreateWorkspace: "owner-only",
  hubPatchWorkspace: "owner-only",
  hubDeleteWorkspace: "owner-only",
  hubPutWorkspaceShape: "owner-only",
  hubPutWorkspaceDoc: "owner-only",
  hubPutPackSkill: "owner-only",
  hubDeletePackSkill: "owner-only",
  hubDeleteWorkspaceDoc: "owner-only",
  hubFlushWorkObservations: "owner-only",
  // KB direct writes and management
  hubKbCommit: "owner-only",
  hubKbRemoveSection: "owner-only",
  hubKbRebuildPreview: "owner-only",
  hubKbRebuildApply: "owner-only",
  hubKbRebuildRestore: "owner-only",
  hubKbRebuildList: "owner-only",
  hubKbSettings: "owner-only",
  hubKbSettingsPatch: "owner-only",
  hubKbCurationPlan: "owner-only",
  hubKbRetire: "owner-only",
  hubMaintenanceKbRetire: "owner-only",
  hubMaintenanceRebuild: "owner-only",
  hubKbMove: "owner-only",
  hubKbDelete: "owner-only",
  hubKbRestore: "owner-only",

  // machine channel and owner console surfaces
  hubMachineCommand: "owner-only",
  hubMachineKeyAck: "owner-only",
  hubMachineKeys: "owner-only",
  hubMachineKeysOf: "owner-only",
  hubMemoryStatus: "owner-only",
  hubMemoryTopics: "owner-only",
  hubKbDomains: "owner-only",
  hubKbDomain: "owner-only",
  hubKbUsage: "owner-only",
  hubSettings: "owner-only",
  hubGetPref: "owner-only",
  hubPutPref: "owner-only",
  hubGetGraphPositions: "owner-only",
  hubPutGraphPositions: "owner-only",
  hubSttToken: "owner-only",
  hubGetKeyUses: "owner-only",
  hubPutKeyUses: "owner-only",
  hubPutConsolePresence: "owner-only",
  hubGetLoadHistory: "owner-only",
  hubPutPresenceWatch: "owner-only",
  hubGetPush: "owner-only",
  hubPutPushSubscription: "owner-only",
  hubDeletePushSubscription: "owner-only",
  hubPostPushActive: "owner-only",
  hubDeletePresenceWatch: "owner-only",
  hubActivityPresence: "owner-only",

  // allowed: work, contribution and graduation requests, the requests a wolf filed, reads, events, usage and activity posts
  hubListWork: "allow",
  hubGetWork: "allow",
  hubGetWorkRecord: "allow",
  hubCreateWork: "allow",
  hubPatchWork: "allow",
  hubPatchWorkBatch: "allow",
  hubRecordWork: "allow",
  hubDeleteWork: "allow",
  hubHoldWork: "allow",
  hubUnholdWork: "allow",
  hubGraduateWork: "allow",
  hubPostWorkObservations: "allow",
  hubPostLoopRunResult: "allow",
  hubListLoops: "allow",
  hubListLoopRuns: "allow",
  hubPostLoopRunNow: "allow",
  hubPostLoopDraft: "allow",
  hubClearLoopAttention: "allow",
  hubGetWorkObservations: "allow",
  hubCreateApproval: "allow",
  hubPostWolfMessage: "allow",
  hubPromoteMessage: "allow",
  hubGetApproval: "allow",
  submitContribution: "allow",
  hubContributions: "allow",
  hubContributionReceipts: "allow",
  hubContributionCheck: "allow",
  hubPreviewGraduation: "allow",
  hubGraduationStatus: "allow",
  hubGraduationObservations: "allow",
  hubConfirmGraduation: "allow",
  hubGraduateWorkNow: "allow",
  hubGraduateDirect: "allow",
  hubKbSearch: "allow",
  hubKbMatch: "allow",
  hubKbCommitList: "allow",
  hubKbChanges: "allow",
  hubKbGraph: "allow",
  hubGraph: "allow",
  hubKbEntry: "allow",
  hubKbManifest: "allow",
  hubKbManifestDiff: "allow",
  hubGetPack: "allow",
  hubListMachines: "allow",
  hubGetMachine: "allow",
  hubGetWolf: "allow",
  hubPresence: "allow",
  hubPackHealth: "allow",
  hubModels: "allow",
  hubNeedsYou: "allow",
  hubUpdates: "allow",
  hubUpdateNotes: "allow",
  hubListWorkspaces: "allow",
  hubGetWorkspace: "allow",
  hubGetWorkspaceInstructions: "allow",
  hubListPackSkills: "allow",
  hubGetPackSkill: "allow",
  hubListPackSkillRevisions: "allow",
  hubGetWorkspaceDoc: "allow",
  hubListWorkspaceDocRevisions: "allow",
  hubEvents: "allow",
  hubActivityIngest: "allow",
  hubActivityHistory: "allow",
  hubUsagePost: "allow",
  hubUsage: "allow",
  hubUsageStats: "allow",
  hubLimits: "allow",
  hubLimitsPost: "allow",
  hubKbHistory: "allow",
  hubKbActivity: "allow",
  hubActivityStats: "allow", // pure reads the CLI exposes (usage, usage stats, kb activity)
  registryListInstances: "allow",
};

/**
 * Legacy routes that keep their own handler checks (wolfActorFor, domain checks, per-scope filtering). Any scope may reach the handler; it
 * decides. Each of these is meant to be reachable by a worker (wolf or machine) token: work and contribution routes act as the token's wolf
 * (a wolf token as itself only), the KB reads, the events stream (filtered by scope) and the collection reads are open to paired callers.
 */
export const HANDLER_CHECKED: ReadonlySet<string> = new Set([
  "listWolves",
  "hubListWork",
  "hubGetWorkRecord",
  "submitContribution",
  "hubContributions",
  "hubContributionReceipts",
  "hubContributionCheck",
  "hubKbMatch",
  "hubCreateWork",
  "hubPatchWork",
  "hubPatchWorkBatch",
  "hubGetWork",
  "hubRecordWork",
  "hubDeleteWork",
  "hubHoldWork",
  "hubUnholdWork",
  "hubGraduateWork",
  "hubPostWorkObservations",
  "hubPostLoopRunResult",
  "hubListLoops",
  "hubListLoopRuns",
  "hubPostLoopRunNow",
  "hubPostLoopDraft",
  "hubClearLoopAttention",
  "hubGetWorkObservations",
  "hubCreateApproval",
  "hubPostWolfMessage",
  "hubPromoteMessage",
  "hubGetApproval",
  "hubKbGraph",
  "hubGraph",
  "hubKbEntry",
  "hubEvents",
  "hubActivityIngest",
  "hubActivityHistory",
  // handler-refused for a wolf or machine token with their own error codes (request_forbidden, the key-ack and domain-write messages) or, for the
  // KB manifest, diff and changes, a per-domain grant check that lets a granted worker sync
  "hubKbManifest",
  "hubKbManifestDiff",
  "hubKbChanges",
  "hubKbCommit",
  "hubKbCommitList",
  "hubKbSearch",
  "hubUsagePost",
  "hubListApprovals",
  "hubDecideApprovals",
  "hubApproveApproval",
  "hubRejectApproval",
  "hubGraduateDirect",
  "hubPreviewGraduation",
  "hubGraduationStatus",
  "hubGraduationObservations",
  "hubConfirmGraduation",
  "hubGraduateWorkNow",
  "hubMachineKeyAck",
  "hubMachineCommand",
  "registryListInstances",
]);

/**
 * Documented public exemption (decision 0064): when HUBD_STATIC_DIR is set, GET/HEAD of any path no protocol route owns and that is not under
 * /v1 serves the console's static export with no token. It reads only that directory; every /v1 route, /healthz and /pair keep their own rules.
 */
export function isStaticPublicPath(method: string, pathname: string): boolean {
  return (method === "GET" || method === "HEAD") && pathname !== "/v1" && !pathname.startsWith("/v1/");
}

/** Token, pairing, device and Google client writes: a gate-marked token (short-lived, for F10 gate routes only) never reaches them. */
const GATE_DENIED: ReadonlySet<string> = new Set([
  "hubMintPairingCode",
  "hubIssueToken",
  "hubGateToken",
  "hubRevokeDevice",
  "hubPutGoogleClient",
  "hubDeleteGoogleClient",
]);

/** 403 unless the identity's scope kind is in `allowed`. */
function requireScope(identity: { scope: ParsedTokenScope }, allowed: readonly ScopeKind[]): void {
  if (!allowed.includes(identity.scope.kind)) throw new HubError("forbidden", scopeRefusal(identity.scope.kind));
}

/**
 * The dispatch check for an authenticated request to route `name`. A name that is not a protocol route at all is a programming error and throws
 * a plain Error (a 500), never a silent pass. A wolfd-only route (no `scope: "hub"`) is not served here: the dispatch answers 404 after this returns.
 */
export function requireRouteScope(identity: { scope: ParsedTokenScope; gate?: boolean }, name: string): void {
  if (!Object.values(HUB_ROUTE_NAMES).some((v) => v.name === name)) throw new Error(`requireRouteScope: ${name} is not a protocol route`);
  if (identity.gate && GATE_DENIED.has(name)) throw new HubError("forbidden", "a gate token cannot manage tokens or devices");
  if (identity.scope.kind === "wolf" && WOLF_VERBS[name] === "owner-only")
    throw new HubError("forbidden", `a wolf-scoped token cannot do this: ${name} is owner-only`);
  const allowed = ROUTE_SCOPES[name];
  if (allowed) return requireScope(identity, allowed);
  if (!hubServes(name)) return;
  if (!HANDLER_CHECKED.has(name)) throw new HubError("forbidden", `route ${name} is not classified for token scopes`);
}
