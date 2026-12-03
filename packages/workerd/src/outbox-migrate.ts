/**
 * Migration of outbox files written before F12 into the F1c item shape (work-wolfpack-VSkv97Y).
 *
 * Two older shapes exist on disk:
 *  - the first contribution file `{id, wolf, contribution, queuedAt}`;
 *  - the widened F4 item `{id, type, order, wolf, method, path, body, idempotencyKey, queuedAt, ifMatch?, attempts?, ...}`
 *    with legacy hub paths (`/contributions`, `/work/...`, `/v1/workapi/work/...`).
 *
 * `migrateLegacyItem` returns the contract item (plus its sidecar) or undefined when no faithful mapping exists. The caller
 * never deletes such a file: it moves it to `legacy/` untouched, so nothing is lost and the operator can see it.
 * The old `idempotencyKey` becomes the new `id`, so the hub still recognises a write it already applied.
 */
import { parseStoredItem, type OutboxItem } from "./outbox-item.js";

const KEY_RE = /^[A-Za-z0-9._-]{1,128}$/;

/** Legacy hub path -> /v1 contract path. A path already under /v1 (other than the old /v1/workapi proxy) is kept. */
export function v1PathOf(path: string): string {
  if (path.startsWith("/v1/workapi/")) return "/v1/" + path.slice("/v1/workapi/".length);
  if (path.startsWith("/v1/")) return path;
  if (path === "/contributions" || path.startsWith("/work") || path.startsWith("/activity")) return "/v1" + path;
  return path;
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

/**
 * Map one parsed legacy file to the F1c item. `seq` is assigned by the caller (name order); `fallbackAt` stands in for a
 * missing or invalid `queuedAt`.
 */
export function migrateLegacyItem(raw: unknown, id: string, seq: number, fallbackAt: string): OutboxItem | undefined {
  if (!isObj(raw)) return undefined;
  const queuedAt = typeof raw.queuedAt === "string" && !Number.isNaN(Date.parse(raw.queuedAt)) ? new Date(raw.queuedAt).toISOString() : fallbackAt;
  const meta: Record<string, unknown> = {};
  for (const k of ["wolf", "attempts", "lastError", "nextAttemptAt", "held"]) if (raw[k] !== undefined) meta[k] = raw[k];

  let type: unknown;
  let method: unknown;
  let path: unknown;
  let body: unknown;
  const ifMatch: unknown = raw.ifMatch;
  let key = id;
  if (typeof raw.wolf === "string" && isObj(raw.contribution) && raw.type === undefined) {
    type = "contribution";
    method = "POST";
    path = "/v1/contributions";
    body = raw.contribution;
  } else if (typeof raw.type === "string" && typeof raw.path === "string") {
    type = raw.type;
    method = raw.method;
    path = v1PathOf(raw.path);
    body = raw.body;
    if (typeof raw.idempotencyKey === "string" && KEY_RE.test(raw.idempotencyKey)) key = raw.idempotencyKey;
    // The old Record append was a PATCH op on the item; the contract has its own route.
    if (type === "record" && method === "PATCH" && isObj(body) && body.op === "recordAppend") {
      const keys = Object.keys(body);
      if (keys.some((k) => k !== "op" && k !== "lines") || !Array.isArray(body.lines)) return undefined; // a `group` has no v1 home: park it
      path = `${path}/record`;
      method = "POST";
      body = { lines: body.lines };
    }
  } else return undefined;

  return parseStoredItem({ id: key, type, enqueuedAt: queuedAt, seq, method, path, ...(ifMatch !== undefined ? { ifMatch } : {}), body, ...meta });
}
