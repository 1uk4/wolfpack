import { randomUUID } from "node:crypto";
import {
  CONNECTIONS_PER_WOLF_MAX,
  type AckConnectionChangeBody,
  type CatalogueTool,
  type Connection,
  type ConnectionChange,
  type ConnectionRulesResponse,
  type ConnectionStatusBody,
  type ConnectionTool,
  type CreateConnectionBody,
  type PublishCatalogueBody,
  type ReplaceConnectionKeyBody,
  type ServiceBlock,
  type ToolRule,
  type WolfConnectionKey,
} from "@wolfpack/protocol";
import { HubError } from "../../server/errors.js";
import { createConnectionFiles, type StoredConnection, type WolfState } from "./connection-files.js";

const POSTHOG_HOST = "mcp.posthog.com";
const POSTHOG_ORIGIN = `https://${POSTHOG_HOST}`;

const conflict = (m: string) => new HubError("conflict", m);
const noConnection = () => new HubError("not_found", "no such connection");

function serviceFor(service: Connection["service"], url: string): Connection["service"] {
  const u = new URL(url);
  const theirs = u.hostname.replace(/\.+$/, "") === POSTHOG_HOST;
  if (theirs && u.origin !== POSTHOG_ORIGIN) throw new HubError("invalid_request", `PostHog's address must start with ${POSTHOG_ORIGIN}/`);
  if (!theirs && service === "posthog") throw new HubError("invalid_request", `a posthog service must be at ${POSTHOG_ORIGIN}`);
  return theirs ? "posthog" : service;
}

export type ConnectionStore = ReturnType<typeof createConnectionStore>;

export function createConnectionStore(dataDir: string, now: () => number = Date.now) {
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
  function commit(wolf: string, edit: (draft: WolfState) => void): void {
    const draft = structuredClone(load(wolf));
    edit(draft);
    files.writeState(wolf, draft);
    cache.set(wolf, draft);
  }
  const find = (state: WolfState, id: string): StoredConnection => {
    const c = state.connections.find((x) => x.id === id);
    if (!c) throw noConnection();
    return c;
  };
  const view = (wolf: string, c: StoredConnection): Connection => {
    const { hasKey: _h, allow: _a, capturedAt: _c, pending, ...rest } = c;
    return { ...rest, wolf, keyPending: pending?.kind === "key" };
  };
  const dropSealed = (wolf: string, pending: StoredConnection["pending"]) => {
    if (pending?.kind === "key") files.removeSealed(`${wolf}.${pending.changeId}`);
  };
  function loseKey(c: StoredConnection, message: string): void {
    delete c.pending;
    c.failure = { reason: "bad_seal", message, at: stamp() };
    if (!c.hasKey) c.state = "key_failed";
    c.updatedAt = stamp();
  }
  function checkDelivery(wolf: string, body: { fingerprint: string; changeId: string }): void {
    const s = load(wolf);
    if (s.key?.fingerprint !== body.fingerprint) throw conflict("that is not the wolf's current key; reload and check it again");
    if (s.usedChangeIds.includes(body.changeId)) throw conflict("that change id has been used");
  }

  const wanted = new Set<string>();
  for (const wolf of files.wolves()) {
    try {
      const lost = load(wolf).connections.filter((c) => c.pending?.kind === "key" && files.readSealed(wolf, c.pending.changeId) === undefined);
      if (lost.length)
        commit(wolf, (d) => {
          for (const c of lost) loseKey(find(d, c.id), "The hub no longer has this key. Enter it again.");
        });
      for (const c of load(wolf).connections) if (c.pending?.kind === "key") wanted.add(`${wolf}.${c.pending.changeId}`);
    } catch (e) {
      console.error(`hubd: connections of ${wolf} are unusable: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  for (const name of files.sealedNames()) if (!wanted.has(name)) files.removeSealed(name);

  return {
    list(wolf: string): { connections: Connection[]; wolfKey?: WolfConnectionKey } {
      const s = load(wolf);
      return { connections: s.connections.map((c) => view(wolf, c)), ...(s.key ? { wolfKey: s.key } : {}) };
    },

    detail(wolf: string, id: string, blocks: ServiceBlock[], page: { limit: number; cursor?: string }) {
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
      };
    },

    create(wolf: string, body: Required<Pick<CreateConnectionBody, "keyHeader">> & CreateConnectionBody): Connection {
      const service = serviceFor(body.service, body.url);
      checkDelivery(wolf, body);
      const s = load(wolf);
      if (s.connections.some((c) => c.id === body.id)) throw conflict("that connection id exists");
      if (s.connections.length >= CONNECTIONS_PER_WOLF_MAX) throw conflict(`a wolf can have ${CONNECTIONS_PER_WOLF_MAX} connections at most`);
      files.removeTools(wolf, body.id);
      files.writeSealed(wolf, body.changeId, body.sealed);
      try {
        commit(wolf, (d) => {
          d.usedChangeIds.push(body.changeId);
          d.connections.push({
            id: body.id,
            service,
            name: body.name,
            url: body.url,
            keyHeader: body.keyHeader,
            ...(body.privateOrigin ? { privateOrigin: body.privateOrigin } : {}),
            state: "waiting",
            updatedAt: stamp(),
            hasKey: false,
            allow: [],
            capturedAt: null,
            pending: { kind: "key", changeId: body.changeId, ...(body.privateOrigin ? { privateOrigin: body.privateOrigin } : {}), seq: ++d.seq },
          });
        });
      } catch (e) {
        files.removeSealed(`${wolf}.${body.changeId}`);
        throw e;
      }
      return view(wolf, find(load(wolf), body.id));
    },

    replaceKey(wolf: string, id: string, body: ReplaceConnectionKeyBody): Connection {
      const cur = find(load(wolf), id);
      if (cur.state === "disconnecting") throw conflict("this connection is being disconnected");
      if (body.privateOrigin !== undefined && body.privateOrigin !== new URL(cur.url).origin)
        throw new HubError("invalid_request", "the approval must name the origin of the address");
      checkDelivery(wolf, body);
      files.writeSealed(wolf, body.changeId, body.sealed);
      try {
        commit(wolf, (d) => {
          const c = find(d, id);
          d.usedChangeIds.push(body.changeId);
          c.pending = { kind: "key", changeId: body.changeId, ...(body.privateOrigin ? { privateOrigin: body.privateOrigin } : {}), seq: ++d.seq };
          delete c.failure;
          if (!c.hasKey) c.state = "waiting";
          c.updatedAt = stamp();
        });
      } catch (e) {
        files.removeSealed(`${wolf}.${body.changeId}`);
        throw e;
      }
      dropSealed(wolf, cur.pending);
      return view(wolf, find(load(wolf), id));
    },

    disconnect(wolf: string, id: string): Connection {
      const cur = find(load(wolf), id);
      if (cur.state !== "disconnecting") {
        const changeId = `ch-${randomUUID()}`;
        commit(wolf, (d) => {
          const c = find(d, id);
          d.usedChangeIds.push(changeId);
          c.state = "disconnecting";
          c.allow = [];
          c.capturedAt = null;
          c.pending = { kind: "disconnect", changeId, seq: ++d.seq };
          delete c.failure;
          c.updatedAt = stamp();
        });
        dropSealed(wolf, cur.pending);
        files.removeTools(wolf, id);
      }
      return view(wolf, find(load(wolf), id));
    },

    putRules(wolf: string, id: string, rules: ToolRule[]): void {
      const cur = find(load(wolf), id);
      if (cur.state === "disconnecting") throw conflict("this connection is being disconnected");
      if (rules.some((r) => r.mode === "ask")) throw new HubError("invalid_request", "ask first is not available on this hub yet");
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
        c.updatedAt = stamp();
      });
    },

    registerKey(wolf: string, publicKey: string, fingerprint: string): void {
      const s = load(wolf);
      if (s.key?.publicKey === publicKey) return;
      const stale = s.connections.filter((c) => c.pending?.kind === "key");
      commit(wolf, (d) => {
        d.key = { publicKey, fingerprint, registeredAt: stamp() };
        for (const c of stale) loseKey(find(d, c.id), "The wolf's key changed before it could read this one. Enter the key again.");
      });
      for (const c of stale) dropSealed(wolf, c.pending);
    },

    changes(wolf: string): ConnectionChange[] {
      const pending = load(wolf)
        .connections.flatMap((c) => (c.pending ? [{ c, p: c.pending }] : []))
        .sort((a, b) => a.p.seq - b.p.seq);
      return pending.map(({ c, p }): ConnectionChange => {
        if (p.kind === "disconnect") return { kind: "disconnect", connectionId: c.id, changeId: p.changeId };
        const sealed = files.readSealed(wolf, p.changeId);
        if (sealed === undefined) throw new HubError("engine_error", "a pending key is missing on the hub; restart the hub");
        return {
          kind: "key",
          connectionId: c.id,
          service: c.service,
          url: c.url,
          keyHeader: c.keyHeader,
          changeId: p.changeId,
          sealed,
          ...(p.privateOrigin ? { privateOrigin: p.privateOrigin } : {}),
        };
      });
    },

    ack(wolf: string, changeId: string, body: AckConnectionChangeBody): void {
      const cur = load(wolf).connections.find((c) => c.pending?.changeId === changeId);
      if (!cur?.pending) return;
      const disconnected = cur.pending.kind === "disconnect" && body.ok;
      commit(wolf, (d) => {
        if (disconnected) {
          d.connections = d.connections.filter((c) => c.id !== cur.id);
          return;
        }
        const c = find(d, cur.id);
        const pending = c.pending!;
        c.updatedAt = stamp();
        if (!body.ok) c.failure = { reason: body.reason, ...(body.message ? { message: body.message } : {}), at: stamp() };
        if (pending.kind === "disconnect") return;
        delete c.pending;
        if (body.ok) {
          c.state = "connected";
          c.hasKey = true;
          if (pending.privateOrigin) c.privateOrigin = pending.privateOrigin;
          else delete c.privateOrigin;
          delete c.failure;
        } else if (!c.hasKey) c.state = "key_failed";
      });
      dropSealed(wolf, cur.pending);
    },

    setStatus(wolf: string, id: string, body: ConnectionStatusBody): void {
      const cur = find(load(wolf), id);
      if (cur.state === "disconnecting" || !cur.hasKey || cur.state === body.state) return;
      commit(wolf, (d) => {
        const c = find(d, id);
        c.state = body.state;
        if (body.state === "key_failed") c.failure = { reason: body.reason, ...(body.message ? { message: body.message } : {}), at: stamp() };
        else delete c.failure;
        c.updatedAt = stamp();
      });
    },

    publish(wolf: string, id: string, body: PublishCatalogueBody): void {
      if (find(load(wolf), id).state === "disconnecting") return;
      if (new Set(body.tools.map((t) => t.name)).size !== body.tools.length) throw new HubError("invalid_request", "a tool name is listed twice");
      files.writeTools(wolf, id, body.tools);
      commit(wolf, (d) => void (find(d, id).capturedAt = body.capturedAt));
    },

    rules(wolf: string): ConnectionRulesResponse["connections"] {
      return load(wolf)
        .connections.filter((c) => c.state !== "disconnecting")
        .map((c) => ({ id: c.id, service: c.service, allow: c.allow }));
    },

    keepOnly(active: ReadonlySet<string>): void {
      for (const wolf of files.wolves()) {
        if (active.has(wolf)) continue;
        for (const name of files.sealedNames()) if (name.startsWith(`${wolf}.`)) files.removeSealed(name);
        files.removeWolf(wolf);
        cache.delete(wolf);
      }
    },
  };
}
