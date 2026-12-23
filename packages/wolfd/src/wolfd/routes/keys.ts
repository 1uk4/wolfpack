/**
 * Local key routes: a pack started by `wolfpack up` (no hub) takes its provider key here. Registered only when WOLFPACK_LOCAL_KEYS_FILE is set,
 * so a hub-attached wolfd never serves them. A key goes: shape + provider check -> `<home>/.env` (0600) -> process.env, which the engine reads
 * on every turn, so the next turn uses it with no restart. Never log, echo or return a key.
 */
import type { IncomingMessage } from "node:http";
import { keys } from "../adapters/keys.js";
import type { FetchLike, Uses, UsesByProvider } from "../ports/keys.js";
import { HttpError } from "../http-error.js";
import { readKeyFile, slotEnv, writeKeyFile } from "../lifecycle/key-file.js";
import type { RouteCtx, RouteDef } from "./router.js";

export interface KeysRouteOptions {
  /** WOLFPACK_LOCAL_KEYS_FILE. */
  file: string;
  fetch?: FetchLike;
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Every call must come from this machine, from a page on loopback (or no page at all), under a loopback Host name (a DNS-rebinding page has its own). */
function assertLocal(req: IncomingMessage): void {
  const host = (req.headers.host ?? "").toLowerCase().replace(/:\d+$/, "");
  if (!LOCAL_HOSTS.has(host)) throw new HttpError("forbidden", "keys can only be reached as localhost");
  const addr = req.socket.remoteAddress;
  if (addr !== undefined && !LOOPBACK.has(addr)) throw new HttpError("forbidden", "keys can only be set from this machine");
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let ok = false;
    try {
      const u = new URL(origin);
      ok = (u.protocol === "http:" || u.protocol === "https:") && (u.hostname === "127.0.0.1" || u.hostname === "localhost");
    } catch {
      /* not a URL */
    }
    if (!ok) throw new HttpError("forbidden", "keys can only be set from a page on this machine");
  }
}

export function keysRoutes(o: KeysRouteOptions): RouteDef[] {
  const { CAPABILITIES, PROVIDERS, KeyChecker, normalizeKey, providerForSlot, usesOf, keyUsesFileFor, readKeyUses, writeKeyUses } = keys();
  const checker = new KeyChecker({
    fetch: o.fetch ?? ((url, init) => fetch(url, init)),
  });
  const slotOf = (c: RouteCtx): { slot: string; name: string } => {
    const slot = c.params.slot!;
    const name = slotEnv(slot);
    if (!name || !providerForSlot(slot)) throw new HttpError("not_found", `key slot ${slot}`);
    return { slot, name };
  };
  const usesFile = keyUsesFileFor(o.file);
  const fileHas = (name: string) => !!readKeyFile(o.file, name);

  return [
    {
      key: "GET /v1/keys",
      handler(c) {
        assertLocal(c.req);
        const used = new Set(Object.values(c.svc.opts.tierProviders ?? {}));
        const keys = PROVIDERS.flatMap((p) =>
          p.slots.map((s) => {
            const name = slotEnv(s.id)!;
            const source = fileHas(name) ? "file" : process.env[name]?.trim() ? "env" : "none";
            return {
              slot: s.id,
              provider: p.id,
              name: p.name,
              capabilities: [...p.capabilities],
              keyUrl: p.keyUrl,
              hint: p.shape.hint,
              set: source !== "none",
              source,
              needed: used.has(p.id),
              uses: usesOf(readKeyUses(usesFile), p.id),
            };
          }),
        );
        c.json(200, { local: true, keys });
      },
    },
    {
      key: "PUT /v1/keys/:slot",
      async handler(c) {
        assertLocal(c.req);
        if (!/^application\/json\b/i.test(c.req.headers["content-type"] ?? "")) throw new HttpError("invalid_request", "send Content-Type: application/json");
        const { slot, name } = slotOf(c);
        const body = (await c.body()) as { key?: unknown; uses?: unknown } | undefined;
        const bad = () => new HttpError("invalid_request", "body must be { key?: string, uses?: { chat?: boolean, ... } } with at least one");
        if (!body || typeof body !== "object" || Array.isArray(body)) throw bad();
        if (Object.keys(body).some((k) => k !== "key" && k !== "uses")) throw bad();
        if (body.key === undefined && body.uses === undefined) throw bad();
        if (body.key !== undefined && typeof body.key !== "string") throw bad();
        let uses: Uses | undefined;
        if (body.uses !== undefined) {
          const u = body.uses as Record<string, unknown>;
          if (!u || typeof u !== "object" || Array.isArray(u)) throw bad();
          const provider = providerForSlot(slot)!;
          uses = {};
          for (const [cap, v] of Object.entries(u)) {
            if (!(CAPABILITIES as readonly string[]).includes(cap) || typeof v !== "boolean" || !(provider.capabilities as readonly string[]).includes(cap))
              throw bad();
            uses[cap as keyof Uses] = v;
          }
        }
        const saveUses = () => {
          if (!uses) return true;
          const all: UsesByProvider = readKeyUses(usesFile);
          const pid = providerForSlot(slot)!.id;
          all[pid] = { ...usesOf(all, pid), ...uses };
          try {
            writeKeyUses(usesFile, all);
            return true;
          } catch {
            return false;
          }
        };
        if (body.key === undefined) {
          if (!saveUses()) return c.json(200, { ok: false, kind: "unexpected", reason: "could not save the uses" });
          return c.json(200, { ok: true, slot, set: fileHas(name) || !!process.env[name]?.trim() });
        }
        const key = normalizeKey(body.key as string);
        if (!/^[\x21-\x7e]+$/.test(key) || /["'\\$#]/.test(key))
          return c.json(200, {
            ok: false,
            kind: "rejected",
            reason: "the key contains characters that are not allowed in a key",
          });
        const checked = await checker.check(slot, key);
        if (!checked.ok)
          return c.json(200, {
            ok: false,
            kind: checked.kind,
            reason: checked.reason,
          });
        // Uses first: once the key has changed the answer must be ok.
        if (!saveUses()) return c.json(200, { ok: false, kind: "unexpected", reason: "could not save the uses; the key was not changed" });
        try {
          writeKeyFile(o.file, name, key);
        } catch {
          return c.json(200, {
            ok: false,
            kind: "unexpected",
            reason: "could not write the key file (the uses were saved)",
          });
        }
        process.env[name] = key; // the engine reads this on every turn
        c.json(200, { ok: true, slot, set: true });
      },
    },
    {
      key: "DELETE /v1/keys/:slot",
      handler(c) {
        assertLocal(c.req);
        const { slot, name } = slotOf(c);
        const removeUses = () => {
          const all = readKeyUses(usesFile);
          delete all[providerForSlot(slot)!.id];
          writeKeyUses(usesFile, all);
        };
        if (!fileHas(name)) {
          if (process.env[name]?.trim())
            return c.json(200, {
              ok: false,
              kind: "env",
              reason: "this key comes from the environment, not the key file: unset it where wolfpack was started",
            });
          removeUses();
          return c.json(200, { ok: true, slot, set: false });
        }
        writeKeyFile(o.file, name, undefined);
        delete process.env[name];
        removeUses();
        c.json(200, { ok: true, slot, set: false });
      },
    },
  ];
}
