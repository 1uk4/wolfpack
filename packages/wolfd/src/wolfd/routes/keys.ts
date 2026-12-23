/**
 * Local key routes: a pack started by `wolfpack up` (no hub) takes its provider key here. Registered only when WOLFPACK_LOCAL_KEYS_FILE is set,
 * so a hub-attached wolfd never serves them. A key goes: shape + provider check -> `<home>/.env` (0600) -> process.env, which the engine reads
 * on every turn, so the next turn uses it with no restart. Never log, echo or return a key.
 */
import type { IncomingMessage } from "node:http";
import { PROVIDERS, KeyChecker, normalizeKey, providerForSlot, type FetchLike } from "@wolfpack/client/runtime";
import { HttpError } from "../http-error.js";
import { SLOT_ENV, readKeyFile, writeKeyFile } from "../lifecycle/key-file.js";
import type { RouteCtx, RouteDef } from "./router.js";

export interface KeysRouteOptions {
  /** WOLFPACK_LOCAL_KEYS_FILE. */
  file: string;
  fetch?: FetchLike;
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/** A mutating call must come from this machine, from a page on loopback (or no page at all). */
function assertLocal(req: IncomingMessage): void {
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
  const checker = new KeyChecker({
    fetch: o.fetch ?? ((url, init) => fetch(url, init)),
  });
  const slotOf = (c: RouteCtx): { slot: string; name: string } => {
    const slot = c.params.slot!;
    const name = SLOT_ENV[slot];
    if (!name || !providerForSlot(slot)) throw new HttpError("not_found", `key slot ${slot}`);
    return { slot, name };
  };
  const fileHas = (name: string) => !!readKeyFile(o.file, name);

  return [
    {
      key: "GET /v1/keys",
      handler(c) {
        const used = new Set(Object.values(c.svc.opts.tierProviders ?? {}));
        const keys = PROVIDERS.flatMap((p) =>
          p.slots.map((s) => {
            const name = SLOT_ENV[s.id]!;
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
        const body = (await c.body()) as { key?: unknown } | undefined;
        if (!body || typeof body !== "object" || typeof body.key !== "string" || Object.keys(body).length !== 1)
          throw new HttpError("invalid_request", "body must be { key: string }");
        const key = normalizeKey(body.key);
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
        try {
          writeKeyFile(o.file, name, key);
        } catch {
          return c.json(200, {
            ok: false,
            kind: "unexpected",
            reason: "could not write the key file",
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
        if (!fileHas(name)) {
          if (process.env[name]?.trim())
            return c.json(200, {
              ok: false,
              kind: "env",
              reason: "this key comes from the environment, not the key file: unset it where wolfpack was started",
            });
          return c.json(200, { ok: true, slot, set: false });
        }
        writeKeyFile(o.file, name, undefined);
        delete process.env[name];
        c.json(200, { ok: true, slot, set: false });
      },
    },
  ];
}
