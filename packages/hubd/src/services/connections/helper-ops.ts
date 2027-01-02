import { createHash, randomUUID } from "node:crypto";
import { BlockSchema, keyCodeOf } from "@wolfpack/protocol/helper";
import {
  helperAskDigestText,
  type HelperAckBody,
  type HelperAskBody,
  type HelperCatalogueBody,
  type HelperDeliveryResponse,
  type HelperStatusBody,
} from "@wolfpack/protocol/helper-link";
import {
  googleBlocks,
  type Connection,
  type ListConnectionsResponse,
  type NewConnection,
  type Protection,
  type ReplaceConnectionKeyBody,
  type ServiceBlock,
  type ToolRule,
} from "@wolfpack/protocol";
import { readHelperKey, type HelperSigningKey } from "../../adapters/helper-key.js";
import { HubError } from "../../server/errors.js";
import {
  addWish,
  outstandingTools,
  deriveGone,
  dropExpired,
  behindNarrower,
  dropNeverTaken,
  fateUnknown,
  forgetService,
  hasNewerKey,
  HELPER_QUEUE_MAX,
  isOlderKey,
  newestKey,
  notOff,
  markGone,
  markSeen,
  markStatusRead,
  marksFull,
  mayAllow,
  signNext,
  takeAnswer,
  type Outcome,
  type Stands,
  type Waits,
  type Wish,
} from "../helpers/helper-changes.js";
import { askBlocksAgain, outstandingBlocks, wantBlocks } from "../helpers/helper-blocks.js";
import { continued } from "../helpers/helper-continued.js";
import type { HelperRecord, HelperStore } from "../helpers/helper-store.js";
import type { StoredConnection, WolfState } from "./connection-files.js";
import type { createToolAsks } from "./tool-asks.js";

const STATUS_MAX_AGE_MS = 15 * 60_000;
const REMOVE_THERE = "/usr/local/lib/wolfpack-helper/confirm disconnect";
const REMOVED = "Removed on the computer. ";
const conflict = (m: string) => new HubError("conflict", m);

export interface HelperDeps {
  dataDir: string;
  store: HelperStore;
  hostOf(wolf: string): string | undefined;
}

export interface Move {
  from: string;
  leave(draft: WolfState): void;
  endAsks(): void;
}

export interface HelperOpsContext {
  wolves(): string[];
  load(wolf: string): WolfState;
  commit(wolf: string, edit: (draft: WolfState) => void): void;
  writeTools(wolf: string, id: string, tools: Extract<HelperCatalogueBody, { tools: unknown }>["tools"]): void;
  stamp(): string;
  now(): number;
  asks: ReturnType<typeof createToolAsks>;
}

const userOf = (record: HelperRecord, wolf: string) => record.wolves.find((w) => w.wolfIds.includes(wolf))?.user;
const holds = (record: HelperRecord, user: string, service: string) => record.held.some((h) => h.user === user && h.service === service);
const mayHold = (c: StoredConnection) => c.state === "disconnecting" && c.failure?.reason === "revoke_failed";
const unrefuse = (c: StoredConnection) => {
  delete c.helperRefusal;
  delete c.helperRefused;
};
const refuse = (c: StoredConnection, code: NonNullable<Connection["helperRefusal"]>, kind: string) => {
  c.helperRefusal = code;
  c.helperRefused = kind === "rules" ? "rules" : "key";
};
const strip = (c: StoredConnection) => {
  c.allow = [];
  delete c.ask;
  c.capturedAt = null;
  delete c.omitted;
  delete c.catalogueFailed;
  delete c.failure;
  unrefuse(c);
};

export function createHelperOps(deps: HelperDeps | undefined, cx: HelperOpsContext) {
  function enrolled(wolf: string): { record: HelperRecord; user: string } | undefined {
    const host = deps?.hostOf(wolf);
    if (!deps || host === undefined) return undefined;
    for (const record of deps.store.active()) {
      const user = record.hostId === host ? userOf(record, wolf) : undefined;
      if (user !== undefined) return { record, user };
    }
    return undefined;
  }
  function signingKey(record: HelperRecord): HelperSigningKey | undefined {
    const key = readHelperKey(deps!.dataDir);
    return key?.fingerprint === record.hubKey ? key : undefined;
  }
  function usable(record: HelperRecord): void {
    if (!signingKey(record)) throw conflict("the hub's signing key is not the one this helper was set up with; set the helper up again");
  }
  function held(wolf: string, c: StoredConnection) {
    const found = enrolled(wolf);
    if (!found || !serves(found.record, wolf, c)) throw conflict("the helper that holds this key is no longer set up here");
    usable(found.record);
    return found;
  }
  const widenable = (record: HelperRecord) => {
    if (record.versionBack) throw conflict("the helper went back to an earlier state; set it up again before giving more access");
    if (record.wishes.length >= HELPER_QUEUE_MAX) throw conflict("too many changes wait for the helper");
    if (marksFull(record)) throw conflict("too many changes wait for a confirmation or have an unknown outcome; confirm or reject them on the computer");
  };

  const find = (wolf: string, id: string) => cx.load(wolf).connections.find((c) => c.id === id);
  const edit = (wolf: string, id: string, change: (c: StoredConnection) => void) => {
    if (!find(wolf, id)) return;
    cx.commit(wolf, (d) => {
      const c = d.connections.find((x) => x.id === id)!;
      change(c);
      c.updatedAt = cx.stamp();
    });
  };
  const drop = (wolf: string, id: string) => {
    if (find(wolf, id)) cx.commit(wolf, (d) => void (d.connections = d.connections.filter((c) => c.id !== id)));
  };
  const wolvesOf = (record: HelperRecord, user: string) => {
    const known = new Set(cx.wolves());
    return (record.wolves.find((w) => w.user === user)?.wolfIds ?? []).filter((w) => known.has(w));
  };
  const wasBefore = (record: HelperRecord, wolf: string, helperId: string) => {
    const old = record.formerly?.includes(helperId) ? deps!.store.read(helperId) : undefined;
    return old !== undefined && userOf(old, wolf) === userOf(record, wolf);
  };
  const serves = (record: HelperRecord, wolf: string, c: StoredConnection) => record.helperId === c.helperId || wasBefore(record, wolf, c.helperId!);
  const lookUp = (record: HelperRecord, user: string, id: string) => {
    const unreadable = new Set<string>();
    const found = wolvesOf(record, user).flatMap((wolf) => {
      try {
        const c = find(wolf, id);
        return c && serves(record, wolf, c) ? [{ wolf, c }] : [];
      } catch {
        unreadable.add(wolf);
        return [];
      }
    });
    return { found, unreadable };
  };
  const standing = (record: HelperRecord, user: string, id: string) => lookUp(record, user, id).found;
  const stands =
    (record: HelperRecord): Stands =>
    (user, service, owner) => {
      const { found, unreadable } = lookUp(record, user, service);
      if (found.some(({ c }) => c.state !== "disconnecting")) return true;
      // Another agent's file does not keep a key whose own agent is gone or has dropped the connection.
      return unreadable.size && (owner === undefined || unreadable.has(owner)) ? undefined : false;
    };

  const waits =
    (record: HelperRecord): Waits =>
    (user, service, wolf) => {
      const { found, unreadable } = lookUp(record, user, service);
      if (wolf !== undefined && unreadable.has(wolf)) return true;
      return found.length ? found.some(({ c }) => c.movedFrom !== undefined) : unreadable.size > 0;
    };

  const askForKey = (x: StoredConnection, why = "") => {
    if (!why && x.state === "key_failed" && x.failure) return;
    strip(x);
    x.state = "key_failed";
    x.hasKey = false;
    x.failure = { reason: "store_failed", message: `${why}Enter the key again to use it.`, at: cx.stamp() };
  };

  function takeOver(record: HelperRecord, user: string, wolf: string, { id, state }: StoredConnection): void {
    const removed = record.status?.localDisconnects.some((d) => d.user === user && d.service === id);
    edit(wolf, id, (x) => {
      x.helperId = record.helperId;
      unrefuse(x);
      if (state === "disconnecting") delete x.failure;
      else if (!holds(record, user, id) && !newestKey(record, user, id)) askForKey(x, removed ? REMOVED : "");
    });
  }

  function settleFiles(record: HelperRecord): void {
    for (const { user } of record.wolves)
      for (const wolf of wolvesOf(record, user))
        try {
          for (const c of cx.load(wolf).connections) {
            const former = wasBefore(record, wolf, c.helperId!);
            if (former) takeOver(record, user, wolf, c);
            else if (c.helperId !== record.helperId || mayHold(c)) continue;
            if (c.state === "disconnecting" && !holds(record, user, c.id)) drop(wolf, c.id);
          }
        } catch {}
  }

  type Change = Outcome["change"];
  function applyKey(x: StoredConnection, change: Extract<Change, { kind: "key" }>): void {
    if (x.hasKey && x.privateOrigin !== change.privateOrigin) {
      x.allow = [];
      delete x.ask;
    }
    x.state = "connected";
    x.hasKey = true;
    delete x.failure;
    delete x.catalogueFailed;
    if (change.privateOrigin) x.privateOrigin = change.privateOrigin;
    else delete x.privateOrigin;
  }
  function applyRules(x: StoredConnection, change: Extract<Change, { kind: "rules" }>): void {
    const rules = new Map(x.allow.map((r) => [r.tool, { mode: "allow", hash: r.hash }]));
    for (const r of x.ask ?? []) rules.set(r.tool, { mode: "ask", hash: r.hash });
    for (const r of change.rules)
      if (r.mode === "off") rules.delete(r.tool);
      else rules.set(r.tool, { mode: r.mode, hash: r.definition });
    const of = (mode: string) => [...rules].flatMap(([tool, r]) => (r.mode === mode ? [{ tool, hash: r.hash }] : []));
    x.allow = of("allow");
    if (of("ask").length) x.ask = of("ask");
    else delete x.ask;
  }

  function onAsks<T>(step: () => T): { value: T } | undefined {
    try {
      return { value: step() };
    } catch {
      console.error("hubd: the helper's requests could not be checked or saved; no approval goes out");
      return undefined;
    }
  }

  function settle(record: HelperRecord, { user, change, result, superseded = [], version, askId }: Outcome): void {
    if (change.kind === "approval") return void (askId && onAsks(() => cx.asks.approvalRefused(askId)));
    for (const s of superseded)
      if ("service" in s.change && !isOlderKey(record, s.user, s.change, s.version))
        for (const { wolf, c } of standing(record, s.user, s.change.service)) edit(wolf, c.id, (x) => refuse(x, "superseded", s.change.kind));
    if (!("service" in change)) return;
    for (const { wolf, c } of standing(record, user, change.service)) {
      if (change.kind === "disconnect") {
        if (result === "applied" && c.state === "disconnecting") drop(wolf, c.id);
        continue;
      }
      if (c.state === "disconnecting") continue;
      edit(wolf, c.id, (x) => {
        if (result === "waiting") {
          unrefuse(x);
          if (change.kind === "key" && !x.hasKey) x.state = "waiting";
          return;
        }
        if (result !== "applied") {
          if (isOlderKey(record, user, change, version)) return;
          refuse(x, result, change.kind);
          if (change.kind === "key" && !x.hasKey) x.state = "key_failed";
          return;
        }
        unrefuse(x);
        if (change.kind === "key") applyKey(x, change);
        else if (change.kind === "rules") applyRules(x, change);
      });
    }
  }

  function protectionOf(record: HelperRecord): Protection {
    const reporting = record.status !== undefined && cx.now() - record.status.at <= STATUS_MAX_AGE_MS;
    const reasons = [
      ...(reporting ? [] : ["helper-not-reporting"]),
      ...(record.versionBack || record.statusBehind ? ["helper-version-went-back"] : []),
      ...(record.blocksSkipped ? ["helper-block-not-taken"] : []),
      ...(record.blocksStuck || record.refusedBlocks ? ["helper-blocks-not-applied"] : []),
    ];
    return { state: "not-protected", reasons };
  }

  function createKeyWish(
    c: Pick<StoredConnection, "id" | "service" | "url" | "keyHeader">,
    user: string,
    body: { changeId: string; sealed: string; privateOrigin?: string | undefined; movedFromWolf?: true | undefined },
    deviceId: string,
    wolf: string,
  ): Wish {
    if (new URL(c.url).protocol !== "https:" && body.privateOrigin === undefined)
      throw new HubError("invalid_request", "the helper sends a key over http only to an approved private address");
    return {
      user,
      wolf,
      changeId: body.changeId,
      deviceId,
      narrow: false,
      at: cx.now(),
      sealed: body.sealed,
      change: {
        kind: "key",
        service: c.id,
        serviceKind: c.service,
        sealedSha256: createHash("sha256").update(body.sealed).digest("hex"),
        address: c.url,
        header: c.keyHeader!,
        ...(body.privateOrigin === undefined ? {} : { privateOrigin: body.privateOrigin }),
        ...(body.movedFromWolf ? { movedFromWolf: true } : {}),
      },
    };
  }

  function wantSaved(record: HelperRecord, blocks: ServiceBlock[]): void {
    const taken = blocks.flatMap((b) => BlockSchema.safeParse(b).data ?? []);
    wantBlocks(record, taken, cx.now());
    const skipped = blocks.filter((b) => !BlockSchema.safeParse(b).success);
    if (skipped.length) record.blocksSkipped = skipped;
    else delete record.blocksSkipped;
  }

  return {
    enrolled,

    holding(wolf: string, c: StoredConnection, tool: string, helperId: string) {
      const found = enrolled(wolf);
      if (!found || found.record.helperId !== helperId || !serves(found.record, wolf, c)) return undefined;
      const { record, user } = found;
      const keyPending = [...record.wishes, ...(record.flight ? [record.flight] : [])].some(
        (w) => w.user === user && w.change.kind === "key" && w.change.service === c.id,
      );
      const held = record.versionBack ? "the helper went back to an earlier state; set it up again" : undefined;
      const keyGeneration = record.held.find((h) => h.user === user && h.service === c.id)?.keySha;
      return { keyPending, off: behindNarrower(record, user, c.id, tool), held, keyGeneration };
    },

    ask(record: HelperRecord, body: HelperAskBody, blocks: ServiceBlock[] | undefined): void {
      const found = standing(record, body.user, body.service).find(({ c }) => c.state !== "disconnecting");
      const digest = createHash("sha256").update(helperAskDigestText(body)).digest("hex");
      const taken = cx.asks.fromHelper(record.helperId, body, digest, found && { wolf: found.wolf, service: found.c.service }, blocks);
      const { flight } = record;
      if (!taken || flight?.askId !== body.id) return;
      record.version = Math.max(record.version, flight.version);
      delete record.flight;
      deps!.store.save(record);
    },

    shown(wolf: string): ListConnectionsResponse["helper"] {
      const found = enrolled(wolf);
      if (!found) return undefined;
      const { record, user } = found;
      const { hostId, publicKey, fingerprint } = record;
      const at = (r: HelperRecord) => new Date(r.enrolledAt).toISOString();
      const next = deps!.store.all().find((r) => r.hostId === hostId && r.unheard && !deps!.store.notInForce(r.helperId));
      return {
        hostId,
        user,
        publicKey,
        fingerprint,
        wolves: [...new Set(record.wolves.flatMap((w) => w.wolfIds))].sort(),
        enrolledAt: at(record),
        ...(record.keyChanged ? { keyChanged: true as const } : {}),
        ...(next ? { pendingEnrolment: { enrolledAt: at(next), ...(next.keyChanged ? { keyChanged: true as const } : {}) } } : {}),
      };
    },

    pendingTools(wolf: string, c: StoredConnection): Set<string> {
      const found = enrolled(wolf);
      return found && serves(found.record, wolf, c) ? outstandingTools(found.record, found.user, c.id) : new Set();
    },

    pendingBlocks(wolf: string): ListConnectionsResponse["pendingBlocks"] {
      if (!enrolled(wolf)) return undefined;
      const all = deps!.store.active().map(outstandingBlocks);
      const one = (list: ServiceBlock[]) => [...new Map(list.map((b) => [`${b.service} ${b.tool ?? ""}`, b])).values()];
      const added = one(all.flatMap((p) => p.added as ServiceBlock[]));
      const removed = one(all.flatMap((p) => p.removed as ServiceBlock[]));
      if (!added.length && !removed.length) return undefined;
      return { added, removed, ...(all.some((p) => p.failed) ? { failed: true as const } : {}) };
    },

    view(wolf: string, c: StoredConnection): Partial<Connection> & { keyPending: boolean } {
      const found = enrolled(wolf);
      if (!found || !serves(found.record, wolf, c)) {
        const id = c.helperId!;
        const reasons = [deps?.store.unreadable(id) ? "helper-record-unreadable" : "helper-not-set-up"];
        const other = deps?.store.read(id);
        const movedAway = other !== undefined && other.hostId !== deps!.hostOf(wolf);
        if (deps?.store.notInForce(id) || movedAway) reasons.push("helper-may-still-hold-key");
        return { keyPending: false, protection: { state: "not-protected", reasons } };
      }
      const { record, user } = found;
      const mine = (e: Pick<Wish, "user" | "change">) => e.user === user && "service" in e.change && e.change.service === c.id;
      const unsent = [...record.wishes, ...(record.flight ? [record.flight] : [])].filter(mine);
      const waiting = record.waiting.filter(mine);
      const origin = new URL(c.url).origin;
      const unknown = fateUnknown(record, user, c.id, (block) =>
        (c.service === "google" ? googleBlocks([block]) : [block]).some((b) => b.service === c.service || b.service === origin),
      );
      const newest = newestKey(record, user, c.id);
      const sealed = waiting.find((e) => e === newest);
      const stuck = c.state === "disconnecting" ? record.held.find((h) => h.user === user && h.service === c.id)?.refused : undefined;
      const { flight } = record;
      const late = flight && mine(flight) && flight.expiresAt <= cx.now() && !isOlderKey(record, user, flight.change, flight.version);
      const offRefused = record.refusedOff?.find((r) => r.user === user && r.service === c.id)?.code;
      const refusal: Partial<Connection> = {};
      if (stuck) refuse(refusal as StoredConnection, stuck, "key");
      else if (late) refuse(refusal as StoredConnection, "expired", record.flight!.change.kind);
      else if (offRefused) refuse(refusal as StoredConnection, offRefused, "rules");
      return {
        keyPending: unsent.some((e) => e.change.kind === "key"),
        ...refusal,
        ...(waiting.length || unknown ? { waiting: true as const } : {}),
        ...(sealed?.change.kind === "key" ? { keyCode: keyCodeOf(sealed.change.sealedSha256) } : {}),
        protection: protectionOf(record),
      };
    },

    create(wolf: string, body: Extract<NewConnection, { auth?: "key" | undefined }>, service: Connection["service"], deviceId: string, move?: Move): void {
      const found = enrolled(wolf);
      if (!found) throw conflict("no helper is set up for this agent");
      const { record, user } = found;
      if (body.fingerprint !== record.fingerprint) throw conflict("that is not the helper's current key; reload and check it again");
      if (service !== body.service) throw new HubError("invalid_request", `this address needs the service ${service}`);
      const others = wolvesOf(record, user)
        .filter((other) => other !== wolf)
        .map((other) => {
          try {
            return find(other, body.id) !== undefined;
          } catch {
            return undefined;
          }
        });
      if (others.includes(true)) throw conflict("an agent on the same Linux user has a connection with that id");
      const onItsWay = record.wishes.some((w) => w.user === user && "service" in w.change && w.change.service === body.id);
      if (others.includes(undefined) && (onItsWay || holds(record, user, body.id)))
        throw conflict("that id may belong to a connection of another agent whose file cannot be read; choose another id");
      usable(record);
      widenable(record);
      const c = { id: body.id, service, url: body.url, keyHeader: body.keyHeader };
      const wish = createKeyWish(c, user, { ...body, movedFromWolf: move && true }, deviceId, wolf);
      // An earlier key under this id is disconnected before the new one, and earlier removals on the computer are not about it.
      deriveGone(record, stands(record));
      for (const d of record.status?.localDisconnects ?? []) if (d.user === user && d.service === body.id) markSeen(record, `${d.user} ${d.service} ${d.at}`);
      notOff(record, user, body.id);
      // The wish first: one without its connection is dropped again, a connection without its wish would wait for ever.
      addWish(record, wish);
      deps!.store.save(record);
      move?.endAsks();
      cx.commit(wolf, (d) => {
        d.usedChangeIds.push(body.changeId);
        move?.leave(d);
        d.connections.push({
          ...c,
          name: body.name,
          auth: "key",
          runsOn: "helper",
          helperId: record.helperId,
          ...(body.privateOrigin ? { privateOrigin: body.privateOrigin } : {}),
          state: "waiting",
          updatedAt: cx.stamp(),
          hasKey: false,
          allow: [],
          capturedAt: null,
          ...(move ? { movedFrom: move.from, readableByWolf: true as const } : {}),
        });
      });
    },

    replaceKey(wolf: string, c: StoredConnection, body: ReplaceConnectionKeyBody, deviceId: string): void {
      const { record, user } = held(wolf, c);
      if (body.fingerprint !== record.fingerprint) throw conflict("that is not the helper's current key; reload and check it again");
      widenable(record);
      const wish = createKeyWish(c, user, body, deviceId, wolf);
      addWish(record, wish);
      deps!.store.save(record);
      cx.commit(wolf, (d) => void d.usedChangeIds.push(body.changeId));
      edit(wolf, c.id, (x) => {
        unrefuse(x);
        delete x.failure;
      });
    },

    putRules(wolf: string, c: StoredConnection, rules: ToolRule[], deviceId: string): void {
      if (new Set(rules.map((r) => r.tool)).size !== rules.length) throw new HubError("invalid_request", "a tool is listed twice");
      const { record, user } = held(wolf, c);
      const allowed = new Map(c.allow.map((r) => [r.tool, r.hash]));
      const takesAway = (r: ToolRule) =>
        r.mode === "off" ||
        (r.mode === "ask" && !behindNarrower(record, user, c.id, r.tool) && (allowed.get(r.tool) === r.hash || mayAllow(record, user, c.id, r.tool, r.hash)));
      const narrows = new Set(rules.filter(takesAway));
      if (narrows.size < rules.length) widenable(record);
      for (const narrow of [true, false]) {
        const part = rules.filter((r) => narrows.has(r) === narrow);
        if (!part.length) continue;
        const list = part.map((r) => (r.mode === "off" ? { tool: r.tool, mode: r.mode } : { tool: r.tool, mode: r.mode, definition: r.hash }));
        addWish(record, {
          user,
          wolf,
          changeId: `ch-${randomUUID()}`,
          deviceId,
          narrow,
          at: cx.now(),
          change: { kind: "rules", service: c.id, rules: list },
        });
      }
      deps!.store.save(record);
      edit(wolf, c.id, unrefuse);
    },

    disconnect(wolf: string, c: StoredConnection, deviceId: string): void {
      if (mayHold(c)) return drop(wolf, c.id);
      const now = enrolled(wolf)?.record;
      const helperId = now && wasBefore(now, wolf, c.helperId!) ? now.helperId : c.helperId!;
      const record = deps!.store.read(helperId);
      const user = record && userOf(record, wolf);
      const reachable = record && !deps!.store.notInForce(helperId) && signingKey(record);
      if (record && user && !holds(record, user, c.id)) {
        forgetService(record, user, c.id);
        deps!.store.save(record);
        return drop(wolf, c.id);
      }
      const told = !reachable || now?.helperId !== helperId;
      edit(wolf, c.id, (x) => {
        strip(x);
        x.state = "disconnecting";
        if (told)
          x.failure = {
            reason: "revoke_failed",
            message: `The computer may still hold this key. Remove it there: ${REMOVE_THERE} ${user ?? "<user>"} ${c.id}`,
            at: cx.stamp(),
          };
      });
      if (!record || !user) return;
      markGone(record, user, c.id, deviceId);
      deps!.store.save(record);
    },

    firstCall(record: HelperRecord): void {
      const last = deps!.store.lastHeard(record.hostId);
      // One that another replaced is not the last: the record of that other one cannot be read.
      if (last?.publicKey === record.publicKey && !deps!.store.replacedByOther(last.helperId)) Object.assign(record, continued(last, record));
      delete record.unheard;
      deps!.store.save(record);
      settleFiles(record);
      deps!.store.revokeSuperseded(record.hostId);
    },

    changes(record: HelperRecord, blocks: ServiceBlock[] | undefined): HelperDeliveryResponse {
      const before = JSON.stringify(record);
      if (blocks) wantSaved(record, blocks);
      deriveGone(record, stands(record));
      for (const outcome of dropExpired(record, cx.now())) settle(record, outcome);
      settleFiles(record);
      const key = signingKey(record);
      const settled = onAsks(() => cx.asks.settle(blocks)) !== undefined;
      const checked = settled && blocks !== undefined;
      const flying = record.flight?.askId;
      const may = flying !== undefined && checked ? onAsks(() => cx.asks.maySend(flying)) : undefined;
      if (may?.value === false) delete record.flight;
      const due = checked ? onAsks(() => cx.asks.nextApproval(record.helperId))?.value : undefined;
      const approval: Wish | undefined = due && {
        changeId: `ch-${randomUUID()}`,
        user: due.user,
        change: { kind: "approval", digest: due.digest },
        deviceId: due.device,
        narrow: false,
        at: cx.now(),
        until: due.expiresAt,
        askId: due.id,
      };
      const signed = key ? signNext(record, key, cx.now(), waits(record), approval) : { changes: [] };
      const declined = settled ? (onAsks(() => cx.asks.declined(record.helperId))?.value ?? []) : [];
      // Record first, then mark, both before the answer: nothing leaves the hub unmarked.
      if (JSON.stringify(record) !== before) deps!.store.save(record);
      const approving = record.flight?.askId;
      const marked = approving !== undefined && checked && (flying === undefined || may !== undefined) && onAsks(() => cx.asks.signed(approving));
      const out = { changes: approving === undefined || marked ? signed.changes : [], declined };
      try {
        deps!.store.revokeSuperseded(record.hostId);
      } catch (e) {
        console.error(`hubd: marking the replaced helpers of ${record.hostId} failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      return out;
    },

    ack(record: HelperRecord, body: HelperAckBody): void {
      // The connections first: a crash before the record is saved leaves the answer to be given, and applied, again.
      for (const outcome of takeAnswer(record, body, cx.now())) settle(record, outcome);
      deps!.store.save(record);
    },

    status(record: HelperRecord, body: HelperStatusBody): void {
      record.statusBehind = body.version < record.version;
      record.status = { ...body, at: cx.now() };
      dropNeverTaken(record, body, cx.now());
      // Once per connection, so that a long list cannot make the hub save it again and again.
      const fresh = body.localDisconnects.filter((d) => markSeen(record, `${d.user} ${d.service} ${d.at}`));
      for (const { user, service } of new Map(fresh.map((d) => [`${d.user} ${d.service}`, d])).values()) {
        // A newer key may be on the computer, or on its way: it is disconnected, not forgotten.
        if (hasNewerKey(record, user, service)) {
          for (const { wolf, c } of standing(record, user, service))
            edit(wolf, c.id, (x) => {
              strip(x);
              x.state = "disconnecting";
            });
          markGone(record, user, service);
          continue;
        }
        for (const { wolf, c } of standing(record, user, service)) {
          if (c.state === "disconnecting") drop(wolf, c.id);
          else edit(wolf, c.id, (x) => askForKey(x, REMOVED));
        }
        forgetService(record, user, service);
      }
      const reported = new Map(body.services.map((s) => [`${s.user} ${s.service}`, s]));
      const unread: NonNullable<HelperRecord["adopted"]> = [];
      for (const { user, service } of record.adopted ?? []) {
        const onItsWay = record.wishes.some((w) => w.user === user && "service" in w.change && w.change.service === service);
        if (reported.has(`${user} ${service}`) || onItsWay || hasNewerKey(record, user, service)) continue;
        const { found, unreadable } = lookUp(record, user, service);
        if (unreadable.size) {
          unread.push({ user, service });
          continue;
        }
        for (const { wolf, c } of found) if (c.state !== "disconnecting") edit(wolf, c.id, (x) => askForKey(x));
        forgetService(record, user, service);
      }
      if (unread.length) record.adopted = unread;
      else delete record.adopted;
      markStatusRead(record);
      for (const { user, service, readableByWolf } of reported.values()) {
        if (!readableByWolf && newestKey(record, user, service)) continue;
        for (const { wolf, c } of standing(record, user, service))
          if (c.readableByWolf !== readableByWolf) edit(wolf, service, (x) => void (x.readableByWolf = readableByWolf));
      }
      deps!.store.save(record);
    },

    async blocksSaved(read: () => Promise<ServiceBlock[]>, helperId?: string): Promise<void> {
      const concerned = () => (deps?.store.active() ?? []).filter((r) => helperId === undefined || r.helperId === helperId);
      if (!concerned().length) return;
      // The pack is saved: a failed read is not an error of that save, and the helper's next fetch reads the blocks again.
      const blocks = await read().catch(() => undefined);
      if (!blocks) return;
      for (const record of concerned()) {
        wantSaved(record, blocks);
        askBlocksAgain(record, cx.now());
        deps!.store.save(record);
      }
    },

    catalogue(record: HelperRecord, body: HelperCatalogueBody): void {
      if ("tools" in body && new Set(body.tools.map((t) => t.name)).size !== body.tools.length)
        throw new HubError("invalid_request", "a tool name is listed twice");
      for (const { wolf, c } of standing(record, body.user, body.service)) {
        if (c.state === "disconnecting") continue;
        if ("failed" in body) {
          edit(wolf, c.id, (x) => void (x.catalogueFailed = body.failed));
          continue;
        }
        cx.writeTools(wolf, c.id, body.tools);
        edit(wolf, c.id, (x) => {
          delete x.catalogueFailed;
          x.capturedAt = body.capturedAt;
          if (body.omitted === undefined) delete x.omitted;
          else x.omitted = body.omitted;
        });
      }
    },
  };
}
