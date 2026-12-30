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
import { createToolAsks, type CurrentTool } from "./tool-asks.js";

const POSTHOG_DOMAIN = "posthog.com";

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

const attempt = (what: string, step: () => void) => {
  try {
    step();
  } catch (e) {
    console.error(`hubd: ${what} failed: ${e instanceof Error ? e.message : String(e)}`);
  }
};
const sealedName = (wolf: string, changeId: string) => `${wolf}.${changeId}`;
const wolfOfSealed = (name: string) => name.slice(0, name.indexOf("."));

export type ConnectionStore = ReturnType<typeof createConnectionStore>;

export function createConnectionStore(dataDir: string, now: () => number = Date.now, asksChanged: () => void = () => {}) {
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
  function currentTool(wolf: string, id: string, tool: string): CurrentTool | undefined {
    const c = load(wolf).connections.find((x) => x.id === id);
    if (!c) return undefined;
    const rule = rulesOf(c).get(tool);
    const published = files.readTools(wolf, id).find((t) => t.name === tool)?.hash;
    return { state: c.state, hasKey: c.hasKey, keyPending: c.pending?.kind === "key", service: c.service, origin: new URL(c.url).origin, rule, published };
  }
  const asks = createToolAsks({ read: files.readAsks, write: files.writeAsks, current: currentTool, now, changed: asksChanged });
  const removeSealed = (name: string) => attempt(`removing the sealed file ${name}`, () => files.removeSealed(name));
  function tidy(wolf: string): void {
    attempt(`tidying the connections of ${wolf}`, () => {
      const { connections } = load(wolf);
      const wanted = new Set(connections.flatMap((c) => (c.pending?.kind === "key" ? [sealedName(wolf, c.pending.changeId)] : [])));
      for (const name of files.sealedNames()) if (wolfOfSealed(name) === wolf && !wanted.has(name)) removeSealed(name);
      const live = new Set(connections.filter((c) => c.state !== "disconnecting").map((c) => c.id));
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
  const find = (state: WolfState, id: string): StoredConnection => {
    const c = state.connections.find((x) => x.id === id);
    if (!c) throw noConnection();
    return c;
  };
  const view = (wolf: string, c: StoredConnection): Connection => {
    const { hasKey: _h, allow: _a, ask: _k, capturedAt: _c, omitted: _o, pending, ...rest } = c;
    return { ...rest, wolf, keyPending: pending?.kind === "key" };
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
    attempt(`reading the connections of ${wolf}`, () => {
      const held = new Set(files.sealedNames());
      const lost = load(wolf).connections.filter((c) => c.pending?.kind === "key" && !held.has(sealedName(wolf, c.pending.changeId)));
      if (lost.length)
        commit(wolf, (d) => {
          for (const c of lost) loseKey(find(d, c.id), "The hub no longer has this key. Enter it again.");
        });
      for (const c of load(wolf).connections) if (c.pending?.kind === "key") wanted.add(sealedName(wolf, c.pending.changeId));
      tidy(wolf);
    });
  }
  for (const name of files.sealedNames()) if (!wanted.has(name)) removeSealed(name);

  return {
    asks,

    list(wolf: string): { connections: Connection[]; wolfKey?: WolfConnectionKey } {
      const s = load(wolf);
      return { connections: s.connections.map((c) => view(wolf, c)), ...(s.key ? { wolfKey: s.key } : {}) };
    },

    detail(wolf: string, id: string, blocks: ServiceBlock[], page: { limit: number; cursor?: string }) {
      const c = find(load(wolf), id);
      const origin = new URL(c.url).origin;
      const mine = blocks.filter((b) => b.service === c.service || b.service === origin);
      const catalogue = files.readTools(wolf, id);
      const rules = rulesOf(c);
      const listed = new Set(catalogue.map((t) => t.name));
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
        return { ...live, name, mode: rule?.mode ?? "off", status };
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
        removeSealed(sealedName(wolf, body.changeId));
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
      asks.revoke(wolf, id, "The key was replaced.");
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
        removeSealed(sealedName(wolf, body.changeId));
        throw e;
      }
      return view(wolf, find(load(wolf), id));
    },

    disconnect(wolf: string, id: string): Connection {
      const cur = find(load(wolf), id);
      if (cur.state !== "disconnecting") {
        const changeId = `ch-${randomUUID()}`;
        asks.revoke(wolf, id, "The service was disconnected.");
        commit(wolf, (d) => {
          const c = find(d, id);
          d.usedChangeIds.push(changeId);
          c.state = "disconnecting";
          c.allow = [];
          delete c.ask;
          c.capturedAt = null;
          delete c.omitted;
          c.pending = { kind: "disconnect", changeId, seq: ++d.seq };
          delete c.failure;
          c.updatedAt = stamp();
        });
      } else tidy(wolf);
      return view(wolf, find(load(wolf), id));
    },

    putRules(wolf: string, id: string, rules: ToolRule[]): void {
      const cur = find(load(wolf), id);
      if (cur.state === "disconnecting") throw conflict("this connection is being disconnected");
      const published = new Map(files.readTools(wolf, id).map((t) => [t.name, t.hash]));
      for (const r of rules)
        if (r.mode !== "off" && published.get(r.tool) !== r.hash) throw conflict("a tool has changed since it was shown; reload and review it again");
      commit(wolf, (d) => {
        const c = find(d, id);
        const merged = rulesOf(c);
        for (const r of rules)
          if (r.mode === "off") merged.delete(r.tool);
          else merged.set(r.tool, { mode: r.mode, hash: r.hash });
        setRules(c, merged);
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
          if (c.state === "disconnecting") continue;
          c.allow = [];
          delete c.ask;
          c.hasKey = false;
          loseKey(c, "The wolf's key changed. Enter this key again and review the tools.");
        }
      });
    },

    changes(wolf: string): ConnectionChange[] {
      const pending = load(wolf)
        .connections.flatMap((c) => (c.pending ? [{ c, p: c.pending }] : []))
        .sort((a, b) => a.p.seq - b.p.seq);
      const gone: string[] = [];
      const out = pending.flatMap(({ c, p }): ConnectionChange[] => {
        if (p.kind === "disconnect") return [{ kind: "disconnect", connectionId: c.id, changeId: p.changeId }];
        let sealed: string | undefined;
        try {
          sealed = files.readSealed(wolf, p.changeId);
        } catch (e) {
          console.error(`hubd: the sealed key of ${wolf} ${c.id} is unreadable: ${e instanceof Error ? e.message : String(e)}`);
          return [];
        }
        if (sealed === undefined) {
          gone.push(c.id);
          return [];
        }
        return [
          {
            kind: "key",
            connectionId: c.id,
            service: c.service,
            url: c.url,
            keyHeader: c.keyHeader,
            changeId: p.changeId,
            sealed,
            ...(p.privateOrigin ? { privateOrigin: p.privateOrigin } : {}),
          },
        ];
      });
      if (gone.length)
        commit(wolf, (d) => {
          for (const id of gone) loseKey(find(d, id), "The hub no longer has this key. Enter it again.");
        });
      return out;
    },

    ack(wolf: string, changeId: string, body: AckConnectionChangeBody): void {
      const cur = load(wolf).connections.find((c) => c.pending?.changeId === changeId);
      if (!cur?.pending) return tidy(wolf);
      const disconnected = cur.pending.kind === "disconnect" && body.ok;
      if (cur.pending.kind === "key" && body.ok) asks.revoke(wolf, cur.id, "The key was replaced.");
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
      commit(wolf, (d) => {
        const c = find(d, id);
        c.capturedAt = body.capturedAt;
        if (body.omitted === undefined) delete c.omitted;
        else c.omitted = body.omitted;
      });
    },

    /** `includeAsk`: the reader knows ask rules. One that does not would refuse the whole answer, so it sees those tools as off. */
    rules(wolf: string, includeAsk: boolean): ConnectionRulesResponse["connections"] {
      return load(wolf)
        .connections.filter((c) => c.state !== "disconnecting")
        .map((c) => ({ id: c.id, service: c.service, allow: c.allow, ...(includeAsk && c.ask ? { ask: c.ask } : {}) }));
    },

    keepOnly(active: ReadonlySet<string>): void {
      const sealed = files.sealedNames();
      let asked: string[] = [];
      attempt("reading the waiting calls", () => (asked = asks.wolves()));
      for (const wolf of new Set([...files.wolves(), ...sealed.map(wolfOfSealed), ...asked])) {
        if (active.has(wolf)) {
          tidy(wolf);
          continue;
        }
        attempt(`withdrawing the waiting calls of ${wolf}`, () => asks.revoke(wolf, undefined, "The wolf was retired or removed.", true));
        cache.delete(wolf);
        for (const name of sealed) if (wolfOfSealed(name) === wolf) removeSealed(name);
        attempt(`removing the connections of ${wolf}`, () => files.removeWolf(wolf));
      }
    },
  };
}
