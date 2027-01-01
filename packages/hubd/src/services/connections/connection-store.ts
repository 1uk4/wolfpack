import { randomUUID } from "node:crypto";
import {
  CONNECTIONS_PER_WOLF_MAX,
  googleBlocks,
  googleStartingRules,
  parseGoogleUrl,
  SIGN_IN_UNANSWERED,
  type AckConnectionChangeBody,
  type CatalogueTool,
  type Connection,
  type ConnectionChange,
  type ListConnectionsResponse,
  type ConnectionRulesResponse,
  type ConnectionStatusBody,
  type ConnectionTool,
  type NewConnection,
  type PublishCatalogueBody,
  type ReplaceConnectionKeyBody,
  type ServiceBlock,
  type SignInChange,
  type ToolRule,
  type WolfConnectionKey,
} from "@wolfpack/protocol";
import { HubError } from "../../server/errors.js";
import { createConnectionFiles, isSealedKind, type StoredConnection, type WolfState } from "./connection-files.js";
import { ackSignIn, createSignInOps, finishIsOver, signInChange } from "./sign-in.js";
import { createToolAsks, type CurrentTool } from "./tool-asks.js";
import { createHelperOps, type HelperDeps } from "./helper-ops.js";

const POSTHOG_DOMAIN = "posthog.com";
const LOST = "The hub no longer has what was sealed. Enter it again.";

const conflict = (m: string) => new HubError("conflict", m);
const noConnection = () => new HubError("not_found", "no such connection");

function serviceFor(service: Connection["service"], url: string): Connection["service"] {
  const { hostname, protocol } = new URL(url);
  if (hostname.endsWith(".")) throw new HubError("invalid_request", "the address's host must not end in a dot");
  const theirs = hostname === POSTHOG_DOMAIN || hostname.endsWith(`.${POSTHOG_DOMAIN}`);
  if (theirs && protocol !== "https:") throw new HubError("invalid_request", "PostHog's address must start with https://");
  if (!theirs && service === "posthog") throw new HubError("invalid_request", `a posthog service must be at ${POSTHOG_DOMAIN}`);
  return theirs ? "posthog" : service;
}

type Rule = { mode: "allow" | "ask"; hash: string };
function rulesOf(c: StoredConnection): Map<string, Rule> {
  const rules = new Map<string, Rule>(c.allow.map((r) => [r.tool, { mode: "allow", hash: r.hash }]));
  for (const r of c.ask ?? []) rules.set(r.tool, { mode: "ask", hash: r.hash });
  return rules;
}
function setRules(c: StoredConnection, rules: Map<string, Rule>): void {
  const of = (mode: Rule["mode"]) => [...rules].flatMap(([tool, r]) => (r.mode === mode ? [{ tool, hash: r.hash }] : []));
  c.allow = of("allow");
  const ask = of("ask");
  if (ask.length) c.ask = ask;
  else delete c.ask;
}

const ASK_ONLY = new Set(["invite_people", "delete_event"]);

const attempt = (what: string, step: () => void) => {
  try {
    step();
  } catch (e) {
    console.error(`hubd: ${what} failed: ${e instanceof Error ? e.message : String(e)}`);
  }
};
const failureOf = ({ reason, message, permissions }: Extract<AckConnectionChangeBody, { ok: false }>, at: string) => ({
  reason,
  ...(message ? { message } : {}),
  ...(permissions ? { permissions } : {}),
  at,
});
const usesGoogle = (c: StoredConnection) => c.service === "google" && (c.state !== "off" || c.signingOut !== undefined);
const sealedName = (wolf: string, changeId: string) => `${wolf}.${changeId}`;
const wolfOfSealed = (name: string) => name.slice(0, name.indexOf("."));

type SignOut = { kind: "sign_out"; changeId: string; seq: number };

export type ConnectionStore = ReturnType<typeof createConnectionStore>;

export function createConnectionStore(
  dataDir: string,
  now: () => number = Date.now,
  asksChanged: () => void = () => {},
  options: { google?: boolean; helpers?: HelperDeps } = {},
) {
  const files = createConnectionFiles(dataDir);
  const cache = new Map<string, WolfState>();
  const stamp = () => new Date(now()).toISOString();

  function load(wolf: string): WolfState {
    let s = cache.get(wolf);
    if (!s) {
      s = files.readState(wolf) ?? { usedChangeIds: [], seq: 0, connections: [] };
      cache.set(wolf, s);
    }
    return s;
  }
  function currentTool(wolf: string, id: string, tool: string, helperId?: string): CurrentTool | undefined {
    const c = load(wolf).connections.find((x) => x.id === id);
    if (!c || (c.runsOn === "helper") !== (helperId !== undefined)) return undefined;
    const published = files.readTools(wolf, id).find((t) => t.name === tool)?.hash;
    const common = { state: c.state, hasKey: c.hasKey, service: c.service, origin: new URL(c.url).origin, published };
    if (helperId === undefined) return { ...common, keyPending: c.pending?.kind === "key", rule: rulesOf(c).get(tool) };
    const holding = helpers.holding(wolf, c, tool, helperId);
    if (!holding) return undefined;
    const { off, ...rest } = holding;
    return { ...common, ...rest, rule: off ? undefined : rulesOf(c).get(tool) };
  }
  const sameName = (name: string) => name.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
  function namedConnection(wolf: string, id: string): { name: string; sameName?: true } | undefined {
    try {
      const all = load(wolf).connections;
      const c = all.find((x) => x.id === id);
      if (!c) return undefined;
      const shared = all.some((x) => x.id !== id && sameName(x.name) === sameName(c.name));
      return { name: c.name, ...(shared ? { sameName: true as const } : {}) };
    } catch {
      return undefined;
    }
  }
  const asks = createToolAsks({ read: files.readAsks, write: files.writeAsks, current: currentTool, connection: namedConnection, now, changed: asksChanged });
  const removeSealed = (name: string) => attempt(`removing the sealed file ${name}`, () => files.removeSealed(name));
  function tidy(wolf: string): void {
    attempt(`tidying the connections of ${wolf}`, () => {
      const { connections } = load(wolf);
      const wanted = new Set(connections.flatMap((c) => (c.pending && isSealedKind(c.pending.kind) ? [sealedName(wolf, c.pending.changeId)] : [])));
      for (const name of files.sealedNames()) if (wolfOfSealed(name) === wolf && !wanted.has(name)) removeSealed(name);
      const live = new Set(connections.filter((c) => c.state !== "disconnecting" && c.state !== "off").map((c) => c.id));
      for (const id of files.toolIds(wolf)) if (!live.has(id)) attempt(`removing the tool list of ${wolf} ${id}`, () => files.removeTools(wolf, id));
    });
  }
  function commit(wolf: string, edit: (draft: WolfState) => void): void {
    const draft = structuredClone(load(wolf));
    edit(draft);
    try {
      files.writeState(wolf, draft);
    } catch (e) {
      cache.delete(wolf);
      throw e;
    }
    cache.set(wolf, draft);
    tidy(wolf);
    attempt(`checking the waiting calls of ${wolf}`, () => asks.settle(undefined, wolf));
  }
  function dropOverdueFinishes(wolf: string): void {
    attempt(`dropping overdue sign-ins of ${wolf}`, () => {
      if (!load(wolf).connections.some((c) => finishIsOver(c, now()))) return;
      commit(wolf, (d) => {
        for (const c of d.connections.filter((x) => finishIsOver(x, now()))) {
          delete c.pending;
          ackSignIn.failed(c, "stale_sign_in");
          c.failure = { reason: "stale_sign_in", message: SIGN_IN_UNANSWERED, at: stamp() };
          c.updatedAt = stamp();
        }
      });
    });
  }
  const find = (state: WolfState, id: string): StoredConnection => {
    const c = state.connections.find((x) => x.id === id);
    if (!c) throw noConnection();
    return c;
  };
  function othersUseGoogle(wolf: string): boolean {
    try {
      return files.wolves().some((other) => other !== wolf && load(other).connections.some(usesGoogle));
    } catch (e) {
      console.error(`hubd: cannot tell whether another wolf uses Google: ${e instanceof Error ? e.message : String(e)}`);
      return true;
    }
  }
  function checkGoogle(state: WolfState, body: NewConnection): void {
    const google = parseGoogleUrl(body.url) !== undefined;
    if (!google && body.service !== "google") return;
    if (!options.google || !google || body.service !== "google" || body.auth !== "oauth")
      throw new HubError("invalid_request", "a Google connection needs the google service, a sign-in and a Google address");
    if (state.connections.some((c) => c.service === "google")) throw conflict("this wolf already has a Google connection");
  }
  const view = (wolf: string, c: StoredConnection): Connection => {
    if (c.runsOn === "helper") {
      const { hasKey: _h, allow: _a, ask: _k, capturedAt: _c, omitted: _o, helperId: _i, ...rest } = c;
      return { ...rest, wolf, ...helpers.view(wolf, c) };
    }
    const { hasKey: _h, allow: _a, ask: _k, capturedAt: _c, omitted: _o, seedRules: _s, pending, signingOut, signIn, ...rest } = c;
    const signing = pending?.kind === "sign_in_start" ? "start" : pending?.kind === "sign_in_finish" ? "finish" : undefined;
    return {
      ...rest,
      wolf,
      keyPending: pending?.kind === "key",
      ...(signing ? { signInPending: signing } : {}),
      ...(signingOut ? { signOutPending: true as const } : {}),
      ...(c.service === "google" && othersUseGoogle(wolf) ? { googleShared: true as const } : {}),
      ...(signIn && Date.parse(signIn.expiresAt) > now() ? { signIn } : {}),
    };
  };
  function loseKey(c: StoredConnection, message: string): void {
    delete c.pending;
    delete c.signIn;
    c.failure = { reason: "bad_seal", message, at: stamp() };
    if (c.auth === "oauth") {
      if (!c.hasKey || c.state === "waiting") c.state = "needs_sign_in";
    } else if (!c.hasKey) c.state = "key_failed";
    c.updatedAt = stamp();
  }
  function checkUnused(wolf: string, changeId: string): void {
    if (load(wolf).usedChangeIds.includes(changeId)) throw conflict("that change id has been used");
  }
  function disconnecting(d: WolfState, id: string, changeId: string, revokeAll = false): void {
    const c = find(d, id);
    d.usedChangeIds.push(changeId);
    c.state = "disconnecting";
    c.allow = [];
    delete c.ask;
    c.capturedAt = null;
    delete c.omitted;
    delete c.catalogueFailed;
    delete c.signIn;
    delete c.signingOut;
    c.pending = { kind: "disconnect", changeId, seq: ++d.seq, ...(revokeAll ? { revokeAll: true as const } : {}) };
    delete c.failure;
    c.updatedAt = stamp();
  }
  function movable(state: WolfState, id: string, to: Extract<NewConnection, { auth?: "key" | undefined }>): void {
    const old = find(state, id);
    if (old.auth !== "key" || old.runsOn === "helper") throw conflict("only a connection with a key, held by the wolf, can be moved");
    if (old.state === "disconnecting") throw conflict("this connection is being disconnected");
    if (old.url !== to.url || old.keyHeader !== to.keyHeader || old.privateOrigin !== to.privateOrigin)
      throw conflict("a move keeps the address, the header and the private network approval");
  }
  function checkDelivery(wolf: string, body: { fingerprint: string; changeId: string }): void {
    if (load(wolf).key?.fingerprint !== body.fingerprint) throw conflict("that is not the wolf's current key; reload and check it again");
    checkUnused(wolf, body.changeId);
  }
  function commitSealed(wolf: string, body: { changeId: string; sealed: string }, edit: (draft: WolfState) => void): void {
    files.writeSealed(wolf, body.changeId, body.sealed);
    try {
      commit(wolf, edit);
    } catch (e) {
      removeSealed(sealedName(wolf, body.changeId));
      throw e;
    }
  }

  const helpers = createHelperOps(options.helpers, {
    wolves: files.wolves,
    load,
    commit,
    writeTools: files.writeTools,
    stamp,
    now,
    asks,
  });

  const wanted = new Set<string>();
  for (const wolf of files.wolves()) {
    attempt(`reading the connections of ${wolf}`, () => {
      const held = new Set(files.sealedNames());
      const lost = load(wolf).connections.filter((c) => c.pending && isSealedKind(c.pending.kind) && !held.has(sealedName(wolf, c.pending.changeId)));
      if (lost.length)
        commit(wolf, (d) => {
          for (const c of lost) loseKey(find(d, c.id), LOST);
        });
      for (const c of load(wolf).connections) if (c.pending && isSealedKind(c.pending.kind)) wanted.add(sealedName(wolf, c.pending.changeId));
      tidy(wolf);
    });
  }
  for (const name of files.sealedNames()) if (!wanted.has(name)) removeSealed(name);

  return {
    asks,
    helpers,

    list(wolf: string): ListConnectionsResponse {
      dropOverdueFinishes(wolf);
      const s = load(wolf);
      const helper = helpers.shown(wolf);
      const pendingBlocks = helpers.pendingBlocks(wolf);
      return {
        connections: s.connections.map((c) => view(wolf, c)),
        ...(s.key ? { wolfKey: s.key } : {}),
        ...(helper ? { helper } : {}),
        ...(pendingBlocks ? { pendingBlocks } : {}),
      };
    },

    detail(wolf: string, id: string, blocks: ServiceBlock[], page: { limit: number; cursor?: string }) {
      dropOverdueFinishes(wolf);
      const c = find(load(wolf), id);
      const origin = new URL(c.url).origin;
      const mine = (c.service === "google" ? googleBlocks(blocks) : blocks).filter((b) => b.service === c.service || b.service === origin);
      const catalogue = files.readTools(wolf, id);
      const rules = rulesOf(c);
      const listed = new Set(catalogue.map((t) => t.name));
      const pending = c.helperId === undefined ? undefined : helpers.pendingTools(wolf, c);
      const tool = (name: string, live?: CatalogueTool): ConnectionTool => {
        const rule = rules.get(name);
        const status = !live
          ? "unavailable"
          : mine.some((b) => b.tool === undefined || b.tool === name)
            ? "blocked"
            : rule === undefined
              ? "off"
              : rule.hash !== live.hash
                ? "changed"
                : rule.mode === "allow"
                  ? "allowed"
                  : "ask";
        return { ...live, name, mode: rule?.mode ?? "off", status, ...(pending?.has(name) ? { pending: true as const } : {}) };
      };
      const all = [...catalogue.map((t) => tool(t.name, t)), ...[...rules.keys()].filter((name) => !listed.has(name)).map((name) => tool(name))];
      const from = page.cursor === undefined ? 0 : Number(page.cursor);
      if (!Number.isInteger(from) || from < 0) throw new HubError("invalid_request", "bad cursor");
      const to = from + page.limit;
      return {
        connection: view(wolf, c),
        tools: all.slice(from, to),
        total: all.length,
        next: to < all.length ? String(to) : null,
        capturedAt: c.capturedAt,
        ...(c.omitted === undefined ? {} : { omitted: c.omitted }),
      };
    },

    ...createSignInOps({ load, commit, commitSealed, find, view, checkUnused, checkDelivery, stamp, now, revoke: asks.revoke }),

    create(wolf: string, body: NewConnection, deviceId: string): Connection {
      const service = serviceFor(body.service, body.url);
      checkGoogle(load(wolf), body);
      const runsOnHelper = body.auth !== "oauth" && body.runsOn === "helper";
      if (body.auth === "oauth" || runsOnHelper) checkUnused(wolf, body.changeId);
      else checkDelivery(wolf, body);
      const s = load(wolf);
      if (s.connections.some((c) => c.id === body.id)) throw conflict("that connection id exists");
      const from = body.auth === "oauth" ? undefined : body.movedFrom;
      if (from !== undefined && body.auth !== "oauth") movable(s, from, body);
      if (s.connections.filter((c) => c.id !== from).length >= CONNECTIONS_PER_WOLF_MAX)
        throw conflict(`a wolf can have ${CONNECTIONS_PER_WOLF_MAX} connections at most`);
      files.removeTools(wolf, body.id);
      if (body.auth !== "oauth" && body.runsOn === "helper") {
        const move = from && {
          from,
          leave: (d: WolfState) => disconnecting(d, from, `ch-${randomUUID()}`),
          endAsks: () => asks.revoke(wolf, from, "The service was disconnected."),
        };
        helpers.create(wolf, body, service, deviceId, move || undefined);
        return view(wolf, find(load(wolf), body.id));
      }
      const add = (d: WolfState) => {
        d.usedChangeIds.push(body.changeId);
        const approval = body.privateOrigin ? { privateOrigin: body.privateOrigin } : {};
        d.connections.push({
          id: body.id,
          service,
          name: body.name,
          url: body.url,
          ...(body.auth === "oauth" ? { auth: "oauth" } : { auth: "key", keyHeader: body.keyHeader }),
          ...approval,
          state: "waiting",
          updatedAt: stamp(),
          hasKey: false,
          allow: [],
          capturedAt: null,
          ...(service === "google" ? { seedRules: true as const } : {}),
          pending: { kind: body.auth === "oauth" ? "sign_in_start" : "key", changeId: body.changeId, ...approval, seq: ++d.seq },
        });
      };
      if (body.auth === "oauth") commit(wolf, add);
      else commitSealed(wolf, body, add);
      return view(wolf, find(load(wolf), body.id));
    },

    replaceKey(wolf: string, id: string, body: ReplaceConnectionKeyBody, deviceId: string): Connection {
      const cur = find(load(wolf), id);
      if (cur.auth !== "key") throw conflict("this connection signs in; it has no key");
      if (cur.state === "disconnecting") throw conflict("this connection is being disconnected");
      if (body.privateOrigin !== undefined && body.privateOrigin !== new URL(cur.url).origin)
        throw new HubError("invalid_request", "the approval must name the origin of the address");
      if ((cur.readableByWolf === true) !== (body.movedFromWolf === true))
        throw conflict("whether the wolf could read this key has changed; reload and enter it again");
      if (cur.runsOn === "helper") {
        checkUnused(wolf, body.changeId);
        helpers.replaceKey(wolf, cur, body, deviceId);
        return view(wolf, find(load(wolf), id));
      }
      checkDelivery(wolf, body);
      asks.revoke(wolf, id, "The key was replaced.");
      commitSealed(wolf, body, (d) => {
        const c = find(d, id);
        d.usedChangeIds.push(body.changeId);
        c.pending = { kind: "key", changeId: body.changeId, ...(body.privateOrigin ? { privateOrigin: body.privateOrigin } : {}), seq: ++d.seq };
        delete c.failure;
        if (!c.hasKey) c.state = "waiting";
        c.updatedAt = stamp();
      });
      return view(wolf, find(load(wolf), id));
    },

    disconnect(wolf: string, id: string, { revokeAll = false, deviceId = "" } = {}): Connection {
      const cur = find(load(wolf), id);
      if (cur.runsOn === "helper") {
        const before = view(wolf, cur);
        helpers.disconnect(wolf, cur, deviceId);
        const left = load(wolf).connections.find((c) => c.id === id);
        return left ? view(wolf, left) : { ...before, state: "disconnecting" };
      }
      if (cur.state !== "disconnecting") {
        const changeId = `ch-${randomUUID()}`;
        asks.revoke(wolf, id, "The service was disconnected.");
        commit(wolf, (d) => disconnecting(d, id, changeId, revokeAll));
      } else tidy(wolf);
      return view(wolf, find(load(wolf), id));
    },

    putRules(wolf: string, id: string, rules: ToolRule[], deviceId: string): void {
      const cur = find(load(wolf), id);
      if (cur.state === "disconnecting") throw conflict("this connection is being disconnected");
      if (cur.state === "off") throw conflict("this connection is off; sign in first");
      const held = cur.service === "google" && rules.find((r) => r.mode === "allow" && ASK_ONLY.has(r.tool));
      if (held) throw conflict(`${held.tool} can ask first or be off, never be allowed`);
      const published = new Map(files.readTools(wolf, id).map((t) => [t.name, t.hash]));
      for (const r of rules)
        if (r.mode !== "off" && published.get(r.tool) !== r.hash) throw conflict("a tool has changed since it was shown; reload and review it again");
      if (cur.runsOn === "helper") return helpers.putRules(wolf, cur, rules, deviceId);
      commit(wolf, (d) => {
        const c = find(d, id);
        const merged = rulesOf(c);
        for (const r of rules)
          if (r.mode === "off") merged.delete(r.tool);
          else merged.set(r.tool, { mode: r.mode, hash: r.hash });
        setRules(c, merged);
        delete c.seedRules;
        c.updatedAt = stamp();
      });
    },

    registerKey(wolf: string, publicKey: string, fingerprint: string): void {
      const s = load(wolf);
      if (s.key?.publicKey === publicKey) return tidy(wolf);
      const replaced = s.key !== undefined;
      if (replaced) asks.revoke(wolf, undefined, "The wolf's key changed.");
      commit(wolf, (d) => {
        d.key = { publicKey, fingerprint, registeredAt: stamp() };
        if (!replaced) return;
        for (const c of d.connections) {
          if (c.state === "disconnecting" || c.state === "off" || c.runsOn === "helper") continue;
          c.allow = [];
          delete c.seedRules;
          delete c.ask;
          c.hasKey = false;
          loseKey(c, `The wolf's key changed. ${c.auth === "oauth" ? "Sign in" : "Enter this key"} again and review the tools.`);
        }
      });
    },

    changes(wolf: string, { google = false } = {}): (ConnectionChange | SignInChange)[] {
      dropOverdueFinishes(wolf);
      const queued = load(wolf)
        .connections.filter((c) => google || c.service !== "google")
        .flatMap((c) => [
          ...(c.pending ? [{ c, p: c.pending as NonNullable<StoredConnection["pending"]> | SignOut }] : []),
          ...(c.signingOut ? [{ c, p: { kind: "sign_out" as const, ...c.signingOut } }] : []),
        ])
        .sort((a, b) => a.p.seq - b.p.seq);
      const gone: string[] = [];
      const out = queued.flatMap(({ c, p }): (ConnectionChange | SignInChange)[] => {
        const others = c.service === "google" ? othersUseGoogle(wolf) : undefined;
        if (p.kind === "disconnect" || p.kind === "sign_out") {
          const revoke = others === undefined ? {} : { revoke: (p.kind === "disconnect" && p.revokeAll === true) || !others };
          return [{ kind: p.kind, connectionId: c.id, changeId: p.changeId, ...revoke }];
        }
        const approval = p.privateOrigin ? { privateOrigin: p.privateOrigin } : {};
        const target = { connectionId: c.id, service: c.service, url: c.url, changeId: p.changeId, ...approval };
        if (p.kind === "sign_in_start") return [{ kind: p.kind, ...target }];
        let sealed: string | undefined;
        try {
          sealed = files.readSealed(wolf, p.changeId);
        } catch (e) {
          console.error(`hubd: the sealed text of ${wolf} ${c.id} is unreadable: ${e instanceof Error ? e.message : String(e)}`);
          return [];
        }
        if (sealed === undefined) {
          gone.push(c.id);
          return [];
        }
        if (p.kind === "key") return [{ kind: p.kind, ...target, keyHeader: c.keyHeader!, sealed }];
        return [{ ...signInChange(c, target, sealed), ...(others === undefined ? {} : { othersUseGoogle: others }) }];
      });
      if (gone.length)
        commit(wolf, (d) => {
          for (const id of gone) loseKey(find(d, id), LOST);
        });
      return out;
    },

    ack(wolf: string, changeId: string, body: AckConnectionChangeBody): void {
      const signedOut = load(wolf).connections.find((c) => c.signingOut?.changeId === changeId);
      if (signedOut)
        return commit(wolf, (d) => {
          const c = find(d, signedOut.id);
          delete c.signingOut;
          if (body.ok || c.state !== "off") return;
          c.failure = failureOf(body, stamp());
          c.updatedAt = stamp();
        });
      const cur = load(wolf).connections.find((c) => c.pending?.changeId === changeId);
      if (!cur?.pending) return tidy(wolf);
      const disconnected = cur.pending.kind === "disconnect" && body.ok;
      if (cur.pending.kind === "key" && body.ok) asks.revoke(wolf, cur.id, "The key was replaced.");
      if (cur.pending.kind === "sign_in_finish" && body.ok) asks.revoke(wolf, cur.id, "Signed in again.");
      commit(wolf, (d) => {
        if (disconnected) {
          d.connections = d.connections.filter((c) => c.id !== cur.id);
          for (const c of d.connections) if (c.movedFrom === cur.id) delete c.movedFrom;
          return;
        }
        const c = find(d, cur.id);
        const pending = c.pending!;
        c.updatedAt = stamp();
        if (!body.ok) c.failure = failureOf(body, stamp());
        if (pending.kind === "disconnect") return;
        delete c.pending;
        if (pending.kind === "sign_in_start") return ackSignIn.start(c, pending, body, now());
        if (body.ok) {
          c.state = "connected";
          c.hasKey = true;
          if (pending.privateOrigin) c.privateOrigin = pending.privateOrigin;
          else delete c.privateOrigin;
          delete c.failure;
          delete c.signIn;
        } else if (pending.kind === "sign_in_finish") ackSignIn.failed(c, body.reason);
        else if (!c.hasKey) c.state = "key_failed";
      });
    },

    setStatus(wolf: string, id: string, body: ConnectionStatusBody): void {
      const cur = find(load(wolf), id);
      if (cur.runsOn === "helper") return;
      if (body.state !== "connected" && (body.state === "needs_sign_in") !== (cur.auth === "oauth"))
        throw new HubError("invalid_request", `a ${cur.auth} connection cannot be ${body.state}`);
      if (cur.state === "disconnecting" || cur.state === "off" || cur.state === body.state) return;
      const signedInLate = cur.state === "needs_sign_in" && body.state === "connected" && !cur.pending && !cur.signingOut;
      if (!cur.hasKey && !signedInLate) return;
      commit(wolf, (d) => {
        const c = find(d, id);
        c.state = body.state;
        c.hasKey = true;
        if (body.state !== "connected") c.failure = { reason: body.reason, ...(body.message ? { message: body.message } : {}), at: stamp() };
        else delete c.failure;
        c.updatedAt = stamp();
      });
    },

    publish(wolf: string, id: string, body: PublishCatalogueBody): void {
      const { state, runsOn } = find(load(wolf), id);
      if (state === "disconnecting" || state === "off" || runsOn === "helper") return;
      if (new Set(body.tools.map((t) => t.name)).size !== body.tools.length) throw new HubError("invalid_request", "a tool name is listed twice");
      files.writeTools(wolf, id, body.tools);
      commit(wolf, (d) => {
        const c = find(d, id);
        if (c.seedRules) {
          const starting: Record<string, string> = googleStartingRules(parseGoogleUrl(c.url)!);
          const seeded = body.tools.flatMap(({ name, hash }): [string, Rule][] => {
            const mode = starting[name];
            return mode === "allow" || mode === "ask" ? [[name, { mode, hash }]] : [];
          });
          setRules(c, new Map(seeded));
          delete c.seedRules;
        }
        c.capturedAt = body.capturedAt;
        if (body.omitted === undefined) delete c.omitted;
        else c.omitted = body.omitted;
      });
    },

    /** `includeAsk`: the reader knows ask rules. One that does not would refuse the whole answer, so it sees those tools as off. */
    rules(wolf: string, includeAsk: boolean, { google = false } = {}): ConnectionRulesResponse["connections"] {
      return load(wolf)
        .connections.filter((c) => c.state !== "disconnecting" && c.state !== "off" && c.runsOn !== "helper" && (google || c.service !== "google"))
        .map((c) => ({ id: c.id, service: c.service, allow: c.allow, ...(includeAsk && c.ask ? { ask: c.ask } : {}) }));
    },

    keepOnly(active: ReadonlySet<string>): void {
      const sealed = files.sealedNames();
      let asked: string[] = [];
      attempt("reading the waiting calls", () => (asked = asks.wolves()));
      for (const wolf of new Set([...files.wolves(), ...sealed.map(wolfOfSealed), ...asked])) {
        if (active.has(wolf)) {
          dropOverdueFinishes(wolf);
          tidy(wolf);
          continue;
        }
        attempt(`removing the calls of ${wolf}`, () => asks.forget(wolf));
        cache.delete(wolf);
        for (const name of sealed) if (wolfOfSealed(name) === wolf) removeSealed(name);
        attempt(`removing the connections of ${wolf}`, () => files.removeWolf(wolf));
      }
    },
  };
}
