/**
 * Offline signed-token auth for /direct/v1 (work-wolfpack-FAfg6yM, F12 task 8; design 13 §6, decisions 0016 and 0034).
 *
 * The hub signs device tokens (`wpt1.<claims>.<signature>`, Ed25519, at most 72 h). The matching PUBLIC key is published in
 * `pack.yaml` `signing` ({alg, publicKey, kid}) and the pack id is `pack.id` (the token's `iss`). While the hub is reachable
 * `SigningKeyHolder.refresh` caches both in `<configDir>/signing-key.json` (public data only, 0600) and in memory; verification
 * (`@wolfpack/client/node`) then needs no hub. A token is accepted only until its own `exp`: a revoke reaches a machine
 * only when the token expires (no revocation list, signed default).
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseTokenScope, type TokenClaims } from "@wolfpack/protocol";
import { kidOfPublicKey, parseEd25519PublicKey, type SigningKeyInfo } from "@wolfpack/client/node";
import { workerdConfigDir } from "../adapters/hub-config.js";

export type CachedSigningKey = SigningKeyInfo;
const signingKeyCacheFile = (dir = workerdConfigDir()): string => join(dir, "signing-key.json");

const FETCH_TIMEOUT_MS = 10_000;
const MAX_PACK_BYTES = 8 * 1024 * 1024;

/** A usable key: an Ed25519 PEM whose kid is the one the hub derives from it. */
function validKey(k: Partial<CachedSigningKey> | undefined): CachedSigningKey | undefined {
  if (!k?.iss || !k.kid || !k.publicKey) return undefined;
  const pub = parseEd25519PublicKey(k.publicKey);
  return pub && kidOfPublicKey(pub) === k.kid ? { iss: k.iss, kid: k.kid, publicKey: k.publicKey } : undefined;
}

/** Read the public key and pack id out of a GET /v1/pack body (`{pack: PackFile}` or the file itself). Undefined when absent or not a valid key. */
function signingKeyFromPack(body: unknown): CachedSigningKey | undefined {
  const root = body as { pack?: unknown } | null | undefined;
  const p = (root && typeof root === "object" && root.pack && typeof root.pack === "object" && "signing" in (root.pack as object) ? root.pack : root) as
    | { pack?: { id?: string }; signing?: { alg?: string; publicKey?: string; kid?: string } }
    | null
    | undefined;
  const s = p?.signing;
  if (!s || s.alg !== "ed25519") return undefined;
  return validKey({ iss: p?.pack?.id, kid: s.kid, publicKey: s.publicKey });
}

/** https, or plain http only to loopback: the bearer and the key must not cross a network in clear. */
function hubUrlAllowed(hubUrl: string): boolean {
  try {
    const u = new URL(hubUrl);
    if (u.protocol === "https:") return true;
    return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "[::1]" || /^127\./.test(u.hostname));
  } catch {
    return false;
  }
}

/** The machine's copy of the hub public key: in memory, backed by `<dir>/signing-key.json`. */
export class SigningKeyHolder {
  private key: CachedSigningKey | undefined;
  private loaded = false;
  private inflight: Promise<boolean> | undefined;

  constructor(
    readonly dir = workerdConfigDir(),
    private readonly log: (m: string) => void = () => {},
  ) {}

  /** The cached key (read from disk once, then from memory). */
  get(): CachedSigningKey | undefined {
    if (!this.loaded) {
      this.loaded = true;
      try {
        this.key = validKey(JSON.parse(readFileSync(signingKeyCacheFile(this.dir), "utf8")) as Partial<CachedSigningKey>);
      } catch {
        this.key = undefined;
      }
    }
    return this.key;
  }

  private save(k: CachedSigningKey): void {
    const file = signingKeyCacheFile(this.dir);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(k, null, 2) + "\n", { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
    this.key = k;
  }

  /** Online: fetch the pack and cache its public key. One refresh at a time. Returns true when a key is cached afterwards; any failure keeps the old key. */
  refresh(o: { hubUrl: string; token: string; fetch?: typeof fetch }): Promise<boolean> {
    return (this.inflight ??= this.doRefresh(o).finally(() => (this.inflight = undefined)));
  }

  private async doRefresh(o: { hubUrl: string; token: string; fetch?: typeof fetch }): Promise<boolean> {
    if (!hubUrlAllowed(o.hubUrl)) {
      this.log("[workerd] signing key refresh skipped: the hub URL must be https (or loopback)");
      return this.get() !== undefined;
    }
    try {
      const res = await (o.fetch ?? fetch)(`${o.hubUrl.replace(/\/+$/, "")}/v1/pack`, {
        headers: { authorization: `Bearer ${o.token}` },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (Number(res.headers.get("content-length") ?? 0) > MAX_PACK_BYTES) throw new Error("pack body too large");
      const text = await res.text();
      if (text.length > MAX_PACK_BYTES) throw new Error("pack body too large");
      const k = signingKeyFromPack(JSON.parse(text));
      if (!k) {
        this.log("[workerd] signing key refresh: the pack publishes no usable ed25519 key; keeping the cached one");
        return this.get() !== undefined;
      }
      const have = this.get();
      if (have && have.iss !== k.iss) {
        this.log(`[workerd] signing key refresh refused: the pack id changed (${have.iss} -> ${k.iss}); keeping the cached key`);
        return true;
      }
      if (!have || have.kid !== k.kid || have.publicKey !== k.publicKey) {
        if (have) this.log(`[workerd] hub signing key rotated (kid ${have.kid} -> ${k.kid})`);
        this.save(k);
      }
      return true;
    } catch (e) {
      this.log(`[workerd] signing key refresh failed (keeping the cached key): ${e instanceof Error ? e.message : String(e)}`);
      return this.get() !== undefined;
    }
  }
}

/**
 * May this token use /direct/v1 on `machine`, for `wolf` (undefined = a machine-wide route such as the KB mirror)?
 * owner and device: yes. machine:<id>: only this machine. wolf:<name>@<id>: only that wolf on this machine.
 */
export function signedScopeAllows(claims: TokenClaims, machine: string | undefined, wolf: string | undefined): boolean {
  const s = parseTokenScope(claims.scope);
  if (!s) return false;
  if (s.kind === "owner" || s.kind === "device") return true;
  if (s.kind === "machine") return machine !== undefined && s.machine === machine;
  return machine !== undefined && s.machine === machine && wolf !== undefined && s.wolf === wolf;
}

/**
 * The non-GET routes a device token may call on the direct path, as V1_ROUTES keys (`METHOD /path`): thread, turn and card routes
 * (decision 0016 §6: a device does no wolf or pack writes). Data, not code. Reads (GET/HEAD) are always allowed; every other write is 403
 * for a device, so a new write route is denied until it is listed here. owner is unrestricted; machine and wolf tokens only read.
 */
export const DEVICE_WRITE_ROUTES: ReadonlySet<string> = new Set([
  "POST /v1/threads",
  "POST /v1/threads/:id/submit",
  "DELETE /v1/threads/:id/submissions/:messageId",
  "POST /v1/threads/:id/attachments",
  "POST /v1/threads/:id/abort",
  "POST /v1/threads/:id/compact",
  "POST /v1/threads/:id/fresh-start",
  "POST /v1/threads/:id/fresh-start/page",
  "PATCH /v1/threads/:id",
  "POST /v1/threads/:id/archive",
  "DELETE /v1/threads/:id",
  "PUT /v1/threads/:id/focus",
  "DELETE /v1/threads/:id/focus",
  "POST /v1/threads/:id/cards/:callId/answer",
  "POST /v1/threads/:id/cards/:callId/skip",
  "PUT /v1/threads/:id/cards/:callId/pages/:page/draft",
  "POST /v1/threads/:id/cards/:callId/submit",
  "PUT /v1/threads/:id/cards/:callId/note",
  "POST /v1/threads/:id/cards/:callId/questions/:qid/text",
]);

/**
 * The routes only the owner may write on the direct path (work-wolfpack-1bFhZVj): a signed token of any other scope is 403, the
 * wolf's own included. The local direct token is not a signed token and passes.
 */
export const OWNER_WRITE_ROUTES: ReadonlySet<string> = new Set([
  "PUT /v1/wolves/:name/skills/:id",
  "DELETE /v1/wolves/:name/skills/:id",
  "PUT /v1/wolves/:name/prompts/:id",
  "DELETE /v1/wolves/:name/prompts/:id",
  "PUT /v1/wolves/:name/settings",
  "PATCH /v1/wolves/:name/memory/settings",
  "POST /v1/wolves/:name/settings/reveal",
  "POST /v1/wolves/:name/settings/restart",
]);

/** The wolf a wolf-scoped token names on this machine, or undefined for any other scope. */
export function wolfScopeOf(claims: TokenClaims): string | undefined {
  const s = parseTokenScope(claims.scope);
  return s?.kind === "wolf" ? s.wolf : undefined;
}
