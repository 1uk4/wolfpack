import { randomUUID } from "node:crypto";
import {
  CONNECTIONS_PER_WOLF_MAX,
  googleStartingRules,
  parseGoogleUrl,
  type AckConnectionChangeBody,
  type CatalogueTool,
  type Connection,
  type ConnectionChange,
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
/** A wolf that is off and has deleted its copy no longer shares the Google account. */
const usesGoogle = (c: StoredConnection) => c.service === "google" && (c.state !== "off" || c.signingOut !== undefined);
const sealedName = (wolf: string, changeId: string) => `${wolf}.${changeId}`;
const wolfOfSealed = (name: string) => name.slice(0, name.indexOf("."));

type SignOut = { kind: "sign_out"; changeId: string; seq: number };

export type ConnectionStore = ReturnType<typeof createConnectionStore>;

/** Without `google`, no Google connection can be created. */
export function createConnectionStore(dataDir: string, now: () => number = Date.now, options: { google?: boolean } = {}) {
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
  }
  function dropOverdueFinishes(wolf: string): void {
    attempt(`dropping overdue sign-ins of ${wolf}`, () => {
      if (!load(wolf).connections.some((c) => finishIsOver(c, now()))) return;
      commit(wolf, (d) => {
        for (const c of d.connections.filter((x) => finishIsOver(x, now()))) {
          delete c.pending;
          ackSignIn.failed(c, "stale_sign_in");
          c.failure = { reason: "stale_sign_in", message: "The wolf did not answer in time. Sign in again.", at: stamp() };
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
  /** When unsure, true: a revoke would end the other wolves' sign-ins too. */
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
    const { hasKey: _h, allow: _a, capturedAt: _c, omitted: _o, seedRules: _s, pending, signingOut, signIn, ...rest } = c;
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
    list(wolf: string): { connections: Connection[]; wolfKey?: WolfConnectionKey } {
      dropOverdueFinishes(wolf);
      const s = load(wolf);
      return { connections: s.connections.map((c) => view(wolf, c)), ...(s.key ? { wolfKey: s.key } : {}) };
    },

    detail(wolf: string, id: string, blocks: ServiceBlock[], page: { limit: number; cursor?: string }) {
      dropOverdueFinishes(wolf);
      const c = find(load(wolf), id);
      const origin = new URL(c.url).origin;
      const mine = blocks.filter((b) => b.service === c.service || b.service === origin);
      const catalogue = files.readTools(wolf, id);
      const hashes = new Map(c.allow.map((r) => [r.tool, r.hash]));
      const listed = new Set(catalogue.map((t) => t.name));
      const tool = (name: string, live?: CatalogueTool): ConnectionTool => {
        const allowed = hashes.get(name);
        const status = !live
          ? "unavailable"
          : mine.some((b) => b.tool === undefined || b.tool === name)
            ? "blocked"
            : allowed === undefined
              ? "off"
              : allowed === live.hash
                ? "allowed"
                : "changed";
        return { ...live, name, mode: allowed === undefined ? "off" : "allow", status };
      };
      const all = [...catalogue.map((t) => tool(t.name, t)), ...c.allow.filter((r) => !listed.has(r.tool)).map((r) => tool(r.tool))];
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

    ...createSignInOps({ load, commit, commitSealed, find, view, checkUnused, checkDelivery, stamp, now }),

    create(wolf: string, body: NewConnection): Connection {
      const service = serviceFor(body.service, body.url);
      checkGoogle(load(wolf), body);
      if (body.auth === "oauth") checkUnused(wolf, body.changeId);
      else checkDelivery(wolf, body);
      const s = load(wolf);
      if (s.connections.some((c) => c.id === body.id)) throw conflict("that connection id exists");
      if (s.connections.length >= CONNECTIONS_PER_WOLF_MAX) throw conflict(`a wolf can have ${CONNECTIONS_PER_WOLF_MAX} connections at most`);
      files.removeTools(wolf, body.id);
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

    replaceKey(wolf: string, id: string, body: ReplaceConnectionKeyBody): Connection {
      const cur = find(load(wolf), id);
      if (cur.auth !== "key") throw conflict("this connection signs in; it has no key");
      if (cur.state === "disconnecting") throw conflict("this connection is being disconnected");
      if (body.privateOrigin !== undefined && body.privateOrigin !== new URL(cur.url).origin)
        throw new HubError("invalid_request", "the approval must name the origin of the address");
      checkDelivery(wolf, body);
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

    disconnect(wolf: string, id: string, { revokeAll = false } = {}): Connection {
      const cur = find(load(wolf), id);
      if (cur.state !== "disconnecting") {
        const changeId = `ch-${randomUUID()}`;
        commit(wolf, (d) => {
          const c = find(d, id);
          d.usedChangeIds.push(changeId);
          c.state = "disconnecting";
          c.allow = [];
          c.capturedAt = null;
          delete c.omitted;
          delete c.signIn;
          delete c.signingOut;
          c.pending = { kind: "disconnect", changeId, seq: ++d.seq, ...(revokeAll ? { revokeAll: true as const } : {}) };
          delete c.failure;
          c.updatedAt = stamp();
        });
      } else tidy(wolf);
      return view(wolf, find(load(wolf), id));
    },

    putRules(wolf: string, id: string, rules: ToolRule[]): void {
      const cur = find(load(wolf), id);
      if (cur.state === "disconnecting") throw conflict("this connection is being disconnected");
      if (cur.state === "off") throw conflict("this connection is off; sign in first");
      if (cur.service === "google" && rules.some((r) => r.tool === "invite_people" && r.mode === "allow"))
        throw conflict("invite_people cannot be allowed until the wolf can ask first");
      const published = new Map(files.readTools(wolf, id).map((t) => [t.name, t.hash]));
      for (const r of rules)
        if (r.mode === "allow" && published.get(r.tool) !== r.hash) throw conflict("a tool has changed since it was shown; reload and review it again");
      commit(wolf, (d) => {
        const c = find(d, id);
        const allow = new Map(c.allow.map((r) => [r.tool, r.hash]));
        for (const r of rules)
          if (r.mode === "allow") allow.set(r.tool, r.hash);
          else allow.delete(r.tool);
        c.allow = [...allow].map(([tool, hash]) => ({ tool, hash }));
        delete c.seedRules;
        c.updatedAt = stamp();
      });
    },

    registerKey(wolf: string, publicKey: string, fingerprint: string): void {
      const s = load(wolf);
      if (s.key?.publicKey === publicKey) return tidy(wolf);
      const replaced = s.key !== undefined;
      commit(wolf, (d) => {
        d.key = { publicKey, fingerprint, registeredAt: stamp() };
        if (!replaced) return;
        for (const c of d.connections) {
          if (c.state === "disconnecting" || c.state === "off") continue;
          c.allow = [];
          delete c.seedRules;
          c.hasKey = false;
          loseKey(c, `The wolf's key changed. ${c.auth === "oauth" ? "Sign in" : "Enter this key"} again and review the tools.`);
        }
      });
    },

    /** `google`: the wolf understands Google. Without it nothing of Google's is listed, as its schema would refuse the whole list. */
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
      commit(wolf, (d) => {
        if (disconnected) {
          d.connections = d.connections.filter((c) => c.id !== cur.id);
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
      const { state } = find(load(wolf), id);
      if (state === "disconnecting" || state === "off") return;
      if (new Set(body.tools.map((t) => t.name)).size !== body.tools.length) throw new HubError("invalid_request", "a tool name is listed twice");
      files.writeTools(wolf, id, body.tools);
      commit(wolf, (d) => {
        const c = find(d, id);
        if (c.seedRules) {
          const starting: Record<string, string> = googleStartingRules(parseGoogleUrl(c.url)!);
          c.allow = body.tools.filter((t) => starting[t.name] === "allow").map((t) => ({ tool: t.name, hash: t.hash }));
          delete c.seedRules;
        }
        c.capturedAt = body.capturedAt;
        if (body.omitted === undefined) delete c.omitted;
        else c.omitted = body.omitted;
      });
    },

    rules(wolf: string, { google = false } = {}): ConnectionRulesResponse["connections"] {
      return load(wolf)
        .connections.filter((c) => c.state !== "disconnecting" && c.state !== "off" && (google || c.service !== "google"))
        .map((c) => ({ id: c.id, service: c.service, allow: c.allow }));
    },

    keepOnly(active: ReadonlySet<string>): void {
      const sealed = files.sealedNames();
      for (const wolf of new Set([...files.wolves(), ...sealed.map(wolfOfSealed)])) {
        if (active.has(wolf)) {
          dropOverdueFinishes(wolf);
          tidy(wolf);
          continue;
        }
        cache.delete(wolf);
        for (const name of sealed) if (wolfOfSealed(name) === wolf) removeSealed(name);
        attempt(`removing the connections of ${wolf}`, () => files.removeWolf(wolf));
      }
    },
  };
}
