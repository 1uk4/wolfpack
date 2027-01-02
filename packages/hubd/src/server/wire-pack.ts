/** Pack wiring: host lookup, KB usage, activity ingest, the worker link with its contributions, pack summary, scope checks, command hub and pending promotes (moved verbatim out of createHubServer). */
import type { LoadHistory } from "../services/registry/load-history.js";
import { join } from "node:path";
import { INVENTORY_MAX_ENTRIES, WATCH_RENEW_MS, parseTokenScope, type ParsedTokenScope } from "@wolfpack/protocol";
import { readKeyUses } from "@wolfpack/client/node";
import { hubKeyUsesFile } from "./key-uses-file.js";
import { HubError } from "./errors.js";
import { createKbUsage } from "../services/kb/kb-usage.js";
import { createActivityIngest } from "../services/activity/ingest.js";
import { createLinkContributions } from "../services/contributions/link-contributions.js";
import { createLink, type Link } from "../services/registry/link.js";
import { createPackSummary, type PackSummary } from "../services/health/health.js";
import { createCommandHub } from "../services/commands/commands.js";
import { createPendingPromotes, type PendingPromotes } from "../services/curator/pending-promotes.js";
import type { createRegistry } from "../services/registry/registry.js";
import type { createTokenStore, AuthIdentity } from "../services/auth/auth.js";
import type { createKbSettingsStore } from "../services/kb/kb-settings.js";
import type { MachineKeys } from "../services/registry/machine-keys.js";
import type { MachinePresence } from "../services/registry/machine-presence.js";
import type { WatchLeases } from "../services/registry/watch-leases.js";
import { createMachinePresenceLoadEvents } from "../services/registry/machine-presence-events.js";
import type { Relay } from "../services/relay/index.js";
import type { createEventBus } from "../services/events/events.js";
import type { ActivityBus } from "../services/activity/bus.js";
import type { createActorPresence } from "../services/activity/actor-presence.js";
import type { createActivityStats } from "../services/activity/stats.js";
import type { createActivityStore } from "../services/activity/store.js";
import type { IncomingMessage } from "node:http";
import { LEGACY_REFUSED, LEGACY_TOKEN_MESSAGE } from "./actor.js";
import type { HubOptions } from "../server.js";

export interface WirePackDeps {
  packId: string;
  registry: ReturnType<typeof createRegistry>;
  tokens: ReturnType<typeof createTokenStore>;
  authenticate: (req: IncomingMessage) => AuthIdentity | null;
  fireRevoked: (id: string) => void;
  kbSettings: ReturnType<typeof createKbSettingsStore>;
  machineKeys: MachineKeys;
  machinePresence: MachinePresence;
  watchLeases: WatchLeases;
  loadHistory: LoadHistory;
  /** Set here: the lease table calls it when the first watcher arrives / the last leaves. */
  watchHook: { fn: (on: boolean) => void };
  actorPresence: ReturnType<typeof createActorPresence>;
  activityStats: ReturnType<typeof createActivityStats>;
  activityStore: ReturnType<typeof createActivityStore>;
  activityBus: ActivityBus;
  bus: ReturnType<typeof createEventBus>;
  threadActivity: (ev: { verb: string; actor: { wolf?: string; threadId?: string } }) => void;
  recorded: Parameters<typeof createActivityIngest>[0]["onRecorded"];
  domainsOf: (wolf: string) => string[] | undefined;
  roleRefusal: (wolf: string, domain: string) => string | undefined;
  inboxRoot: string;
  receiptsRoot: string;
  /** Late: the relay is built after this wiring. */
  relay: () => Relay;
  /** Called right after the link exists / the pack summary exists, so late readers (revisions, health, token watcher) see them at once. */
  onLink: (l: Link) => void;
  onPackSummary: (p: PackSummary) => void;
  /** A machine reported: retry what it is still owed. */
  onReport: (host: string) => void;
}

export async function wirePack(opts: HubOptions, d: WirePackDeps) {
  const {
    packId,
    registry,
    tokens,
    authenticate,
    fireRevoked,
    kbSettings,
    machineKeys,
    machinePresence,
    actorPresence,
    activityStats,
    activityStore,
    activityBus,
    threadActivity,
    recorded,
    domainsOf,
    roleRefusal,
    inboxRoot,
    receiptsRoot,
  } = d;
  const hostOf = (wolf: string): string | undefined => {
    try {
      const w = registry.get("wolves", wolf) as { host?: string; status?: string };
      return w.status === "retired" ? undefined : w.host || undefined;
    } catch {
      return undefined;
    }
  };
  const kbUsage = createKbUsage({
    file: join(opts.dataDir, "ledger", "kb-usage.json"),
    domains: () => (registry.list("domains") as { name: string }[]).map((d) => d.name),
  });
  const activityIngest = createActivityIngest({
    onEvent: (ev) => {
      threadActivity(ev);
      kbUsage.record(ev);
    },
    onKbSearch: (ev) => kbUsage.record(ev),
    bus: activityBus,
    presence: actorPresence,
    stats: activityStats,
    store: activityStore,
    onRecorded: recorded,
    pack: packId,
    wolfOnHost: (wolf, hostId) => hostOf(wolf) === hostId,
    domainReadable: (domain, hostId) =>
      (registry.list("wolves") as { host?: string; domains?: string[]; status?: string }[]).some(
        (w) => w.host === hostId && w.status !== "retired" && (w.domains ?? []).includes(domain),
      ),
    now: opts.now,
    ratePerSec: opts.activityRatePerSec,
    burst: opts.activityBurst,
  });
  const linkContrib = createLinkContributions({
    knowledgeEnabled: () => kbSettings.effective().knowledge.enabled,
    domainsOf,
    roleRefusal,
    dataDir: opts.dataDir,
    inboxRoot,
    receiptsRoot,
    hostOf,
    send: (h, f) => link.sendToHost(h, f),
    receiptPollMs: opts.receiptPollMs,
    receiptAckTimeoutMs: opts.receiptAckTimeoutMs,
    maxItemBytes: opts.linkContributionMaxBytes,
    seenMax: opts.linkSeenMax,
    faults: opts.linkFaults,
  });
  // Late, as in the old server.ts: a link callback before it is set is a no-op. Link traffic starts only after listenHub, so listen must stay after wirePack.
  let pendingPromotes: PendingPromotes | undefined;
  const emitLoad = createMachinePresenceLoadEvents(d.bus, opts.now ?? Date.now);
  // Watch leases: while any console holds one, every liveLoad host is told to send load, and re-told each WATCH_RENEW_MS (feeds its dead-man).
  let renewTimer: NodeJS.Timeout | undefined;
  const sendWatch = (on: boolean) => {
    for (const h of link.liveLoadHosts()) link.sendToHost(h, { t: "watch", on });
  };
  const expectHistory = (h: string) => link.loadHistory(h) && d.loadHistory.expect(h);
  d.watchHook.fn = (on) => {
    clearInterval(renewTimer);
    renewTimer = undefined;
    if (on) for (const h of link.liveLoadHosts()) expectHistory(h);
    else d.loadHistory.clear();
    sendWatch(on);
    if (on) {
      renewTimer = setInterval(() => sendWatch(true), WATCH_RENEW_MS);
      renewTimer.unref();
    }
  };
  const link = createLink({
    authenticate,
    machineInPack: (h) => (registry.list("hosts") as { name: string }[]).some((x) => x.name === h),
    refusalOf: (req) => (LEGACY_REFUSED.has(req) ? { message: LEGACY_TOKEN_MESSAGE, reason: "repair_required" } : undefined),
    registry,
    timers: opts.linkTimers,
    onHello: (h, hello) => {
      if (hello.pubkey)
        void machineKeys.observe(h, hello.pubkey).catch((e) => console.error(`hubd: recording machine key for ${h} failed: ${(e as Error).message}`));
    },
    onReport: (h, m, entries, wolves) => {
      machinePresence.report(h, m, entries.slice(0, INVENTORY_MAX_ENTRIES), wolves);
      void pendingPromotes?.deliver(h);
      d.onReport(h);
    },
    onLoad: (h, load) => {
      // 1 Hz path: memory-only. No report(), no pendingPromotes.deliver, no snapshot, no disk.
      if (!d.watchLeases.active()) return; // nobody watches: a late or unasked frame is dropped
      const machine = link.machine(h);
      machinePresence.setLoad(h, load);
      d.loadHistory.add(h, load);
      if (machine) emitLoad(machine, load);
    },
    onLoadHistory: (h, now, points) => {
      if (d.watchLeases.active()) d.loadHistory.fill(h, now, points);
    },
    onHostReady: (h, liveLoad) => {
      if (!liveLoad || !d.watchLeases.active()) return;
      expectHistory(h);
      link.sendToHost(h, { t: "watch", on: true });
    },
    onRelayFrame: (h, e, f) => d.relay().onFrame(h, e, f),
    onDown: (h, e, dead) => {
      if (link.epoch(h) === e) d.loadHistory.forget(h);
      d.relay().onDown(h, e, dead);
      commandHub.onDown(h, e);
    },
    onCommandResult: (h, e, f) => commandHub.onResult(h, e, f),
    contributions: { onContribute: (h, f) => linkContrib.onContribute(h, f), onReceiptAck: (h, id) => linkContrib.onReceiptAck(h, id) },
  });
  d.onLink(link);
  link.onPresence((h, p) => machinePresence.setLink(h, p === "online"));
  link.onPresence((h, p) => p === "online" && linkContrib.onHostOnline(h));
  link.onPresence((h, p) => {
    if (p === "online") void pendingPromotes?.deliver(h, { force: true });
  }); // F9d: a machine that comes back takes the promotes it missed
  // A machine that was offline (or started without a key file) catches up on the pack-wide "Use for" ticks: one key.uses per provider that has any.
  link.onPresence((h, p) => {
    if (p !== "online") return;
    const all = readKeyUses(hubKeyUsesFile(opts.dataDir));
    for (const [provider, uses] of Object.entries(all))
      void commandHub.run(h, { kind: "key.uses", args: { provider, uses: uses as Record<string, boolean> } }).catch(() => undefined);
  });
  const packSummary = createPackSummary({
    hosts: () => registry.list("hosts") as { name: string }[],
    wolves: () => registry.list("wolves") as { name: string; host?: string; status?: string }[],
    presence: (h) => link.presence(h),
    machine: (h) => link.machine(h),
    commands: (h) => link.commands(h),
    // A host's label is its newest worker token's label (operator `--label`, else the hostname workerd sent when pairing).
    labels: () =>
      new Map(
        tokens
          .list()
          .filter((t) => t.kind === "worker" && t.hostId && t.label)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          .map((t) => [t.hostId!, t.label] as const),
      ),
    now: opts.now,
  });
  d.onPackSummary(packSummary);
  link.onPresence((h) => packSummary?.presenceChanged(h));
  registry.onChange(() => packSummary?.registryChanged());
  // Scoped tokens follow the pack: a wolf or machine scope must fit it at issue and redeem, and a retired or removed one loses its tokens.
  const scopeFits = (p: ParsedTokenScope): boolean => {
    const hosts = new Set((registry.list("hosts") as { name: string }[]).map((h) => h.name));
    if (p.kind === "machine") return hosts.has(p.machine);
    if (p.kind !== "wolf") return true;
    const w = (registry.list("wolves") as { name: string; host?: string; status?: string }[]).find((x) => x.name === p.wolf);
    return !!w && w.status === "active" && w.host === p.machine && hosts.has(p.machine);
  };
  tokens.setScopeCheck((scope) => {
    const p = parseTokenScope(scope);
    if (!p) throw new HubError("invalid_request", "scope must be owner, device, wolf:<name>@<machine> or machine:<id>");
    if (!scopeFits(p))
      throw new HubError(
        "invalid_request",
        p.kind === "wolf"
          ? `wolf ${p.wolf} is not an active wolf of machine ${p.machine} in the pack`
          : `machine ${(p as { machine: string }).machine} is not in the pack`,
      );
  });
  registry.onChange(() => {
    try {
      const goneIds = tokens.revokeWhere((t) => {
        const p = t.scope ? parseTokenScope(t.scope) : undefined;
        return !!p && (p.kind === "wolf" || p.kind === "machine") && !scopeFits(p);
      });
      for (const id of goneIds) fireRevoked(id); // closes open SSE streams and links of the revoked token now
      if (goneIds.length) console.log(`hubd: revoked ${goneIds.length} scoped token(s) whose wolf or machine left the pack`);
    } catch (e) {
      console.error(`hubd: revoking scoped tokens failed: ${(e as Error).message}`);
    }
  });
  // Publish the PUBLIC half of the signing key (and its kid) into pack.yaml, once: a second start changes nothing (decision 0016).
  try {
    const k = tokens.publicKey();
    await registry.mutatePack((cur) =>
      cur.signing?.publicKey === k.publicKeyPem && cur.signing.kid === k.kid
        ? { next: undefined, out: undefined }
        : { next: { ...cur, signing: { alg: "ed25519" as const, publicKey: k.publicKeyPem, kid: k.kid } }, out: undefined },
    );
  } catch (e) {
    // Not fatal: the hub verifies signed tokens with the public half of auth/signing-key.json (auth.ts), never with pack.yaml `signing`; the pack copy is only for machines that cache it.
    console.error(`hubd: could not publish the signing key into pack.yaml: ${(e as Error).message}`);
  }
  const commandHub = createCommandHub({
    presence: (h) => link.presence(h),
    advertised: (h) => link.commands(h),
    epoch: (h) => link.epoch(h),
    send: (h, f) => link.sendToHost(h, f),
    timeoutMs: opts.commandTimeoutMs,
  });
  pendingPromotes = createPendingPromotes({
    dataDir: opts.dataDir,
    now: () => new Date(opts.now?.() ?? Date.now()),
    run: (h, r) => commandHub.run(h, r),
    wolvesOf: (h) => (registry.list("wolves") as { name: string; host?: string }[]).filter((w) => w.host === h).map((w) => w.name),
    log: (m) => console.error(m),
    ...(opts.pendingPromoteRetryMs !== undefined ? { retryMs: opts.pendingPromoteRetryMs } : {}),
  });
  await pendingPromotes.load();
  return { hostOf, kbUsage, activityIngest, linkContrib, link, packSummary, commandHub, pendingPromotes };
}
