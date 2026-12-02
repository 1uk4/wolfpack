/**
 * Token scope enforcement (F5-6, decision 0005). ONE check point: the dispatch calls requireRouteScope before any handler runs.
 * DEFAULT DENY: a route that is neither in ROUTE_SCOPES nor in HANDLER_CHECKED (nor public) is refused with 403, so a new route
 * must be classified here before any token can call it.
 *
 * Scopes: owner (an owner-flagged console/browser token), device (any other console/browser token), wolf:<name>@<machine>,
 * machine:<id>. A legacy host-scoped worker token reads as machine:<hostId> until F18 retires it.
 */
import { ROUTES, type ParsedTokenScope } from "@wolfpack/protocol";
import { HubError } from "./errors.js";

export type ScopeKind = ParsedTokenScope["kind"];

const READERS: ScopeKind[] = ["owner", "device", "machine", "wolf"];
const OWNER: ScopeKind[] = ["owner"];

/** Route name -> the scope kinds allowed to call it. Pack, machine and wolf reads: everyone paired; pack, machine, wolf and token writes: the owner. */
export const ROUTE_SCOPES: Record<string, ScopeKind[]> = {
  hubGetPack: READERS,
  hubListMachines: READERS,
  hubGetMachine: READERS,
  hubGetWolf: READERS,
  hubPresence: READERS, // pack-wide for every paired scope, by design
  hubPutConsolePresence: ["owner", "device"], // the handler keeps the tokenId binding
  hubPutPack: OWNER,
  hubPatchPack: OWNER,
  hubPatchMachine: OWNER,
  hubCreateWolf: OWNER,
  hubPatchWolf: OWNER,
  hubDeleteWolf: OWNER,
  hubRetireWolf: OWNER,
  hubIssueToken: OWNER,
  hubGateToken: OWNER,
};

/** Legacy routes that keep their own handler checks (deviceCaller, ownerCaller, wolfActorFor, domain checks). Any scope may reach the handler; it decides. */
export const HANDLER_CHECKED: ReadonlySet<string> = new Set([
  "listWolves", "hubListWork", "hubGetWorkRecord", "submitContribution", "hubContributionReceipts", "hubContributionCheck", "hubKbMatch",
  "hubCreateWork", "hubPatchWork", "hubDeleteWork", "hubClaimWork", "hubUnclaimWork", "hubGraduateWork", "hubCreateApproval", "hubGraduateDirect",
  "hubListApprovals", "hubGetApproval", "hubApproveApproval", "hubRejectApproval", "hubKbCommit", "hubKbRemoveSection", "hubKbActivity",
  "hubKbRebuildPreview", "hubKbRebuildApply", "hubKbRebuildRestore", "hubKbRebuildList", "hubKbChanges",
  "hubMachineCommand", "hubMachineKeys", "hubMachineKeyAck", "hubSettings", "hubKbGraph", "hubKbEntry", "hubKbManifest", "hubKbManifestDiff",
  "hubListDevices", "hubRevokeDevice", "hubGetPref", "hubPutPref", "hubMintPairingCode", "hubEvents", "hubActivityIngest", "hubActivityPresence",
  "hubActivityStats",
  // the registry collection routes (hosts, wolves, domains, subscriptions) check an operator actor in registryDispatch
  "registryListHosts", "registryGetHost", "registryCreateHost", "registryUpdateHost", "registryDeleteHost",
  "registryListWolves", "registryGetWolf", "registryCreateWolf", "registryUpdateWolf", "registryDeleteWolf", "registryRetireWolf",
  "registryListDomains", "registryGetDomain", "registryCreateDomain", "registryUpdateDomain", "registryDeleteDomain",
  "registryListSubscriptions", "registryGetSubscription", "registryCreateSubscription", "registryDeleteSubscription",
]);

/** Token, pairing and device writes: a gate-marked token (short-lived, for F10 gate routes only) never reaches them. */
export const GATE_DENIED: ReadonlySet<string> = new Set(["hubMintPairingCode", "hubIssueToken", "hubGateToken", "hubRevokeDevice"]);

/** 403 unless the identity's scope kind is in `allowed`. */
export function requireScope(identity: { scope: ParsedTokenScope }, allowed: readonly ScopeKind[]): void {
  if (!allowed.includes(identity.scope.kind)) throw new HubError("forbidden", `a ${identity.scope.kind}-scoped token cannot do this`);
}

/** The dispatch check for an authenticated request to route `name`. */
export function requireRouteScope(identity: { scope: ParsedTokenScope; gate?: boolean }, name: string): void {
  if (identity.gate && GATE_DENIED.has(name)) throw new HubError("forbidden", "a gate token cannot manage tokens or devices");
  const allowed = ROUTE_SCOPES[name];
  if (allowed) return requireScope(identity, allowed);
  if ((ROUTES as Record<string, { scope?: string }>)[name]?.scope !== "hub") return; // wolf-scoped routes are not served here (the dispatch answers 404)
  if (!HANDLER_CHECKED.has(name)) throw new HubError("forbidden", `route ${name} is not classified for token scopes`);
}

/** For the gate routes (F10): the caller must carry a gate-marked, device-scoped token. 403 otherwise. */
export function requireGate(identity: { scope: ParsedTokenScope; gate?: boolean }): void {
  if (identity.scope.kind !== "device" || identity.gate !== true) throw new HubError("forbidden", "this action needs a gate token: ask the owner to approve it");
}
