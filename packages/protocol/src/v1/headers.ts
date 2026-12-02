/**
 * /v1 request headers and the version gate (design 06 §1 "Versioning" and "Auth"). Pure: the hub wires it in F18.
 *
 * - `X-Protocol-Version`: a single integer (kept). Absent is accepted. A different integer is 426 `version_mismatch`.
 * - `X-Wolfpack-Client`: `name/semver`, optional. Absent is accepted. A malformed value is 400 `invalid_request`
 *   (06 sets no other code; a bad header is a bad request, not a version problem). A semver below the hub's
 *   minimum-client-version setting is 426 `version_mismatch`.
 * - Auth is `Authorization: Bearer <token>` only. `/healthz` and `/v1/pair` skip the auth check.
 */
import { PROTOCOL_VERSION } from "../schemas.js";
import type { V1ErrorCode } from "./errors.js";

export const CLIENT_HEADER = "X-Wolfpack-Client";
export const PROTOCOL_HEADER = "X-Protocol-Version";
/**
 * `Wolfpack-Replay: 1`: the machine outbox sets it on every queued write it sends. With an Idempotency-Key, a stale If-Match is then not a
 * plain 409 but a held needs-you card (work-wolfpack-QH2OaKS). F1c has landed; reconciling this value with its header contract is work-wolfpack-4RWnLKp.
 */
export const REPLAY_HEADER = "Wolfpack-Replay";

/** Paths that skip the auth check. Everything else under `/v1` runs it. */
export const AUTH_EXEMPT_PATHS = ["/healthz", "/v1/pair"] as const;

export function isAuthExempt(path: string): boolean {
  const p = path.split("?")[0]!;
  return (AUTH_EXEMPT_PATHS as readonly string[]).includes(p);
}

/** The bearer token from an `Authorization` header, or undefined (any other scheme, e.g. none or `X-API-Key`, gives none). */
export function parseBearer(authorization: string | undefined): string | undefined {
  const m = /^Bearer ([^\s]+)$/.exec(authorization ?? "");
  return m?.[1];
}

export interface Semver {
  major: number;
  minor: number;
  patch: number;
  /** Dot-separated pre-release part, if any. Build metadata (`+x`) is not accepted. */
  pre?: string;
}

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/** Strict `MAJOR.MINOR.PATCH[-pre]`; undefined when malformed. */
export function parseSemver(s: string): Semver | undefined {
  const m = SEMVER.exec(s);
  if (!m) return undefined;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), ...(m[4] ? { pre: m[4] } : {}) };
}

/** Negative, zero or positive like a sort comparator. A pre-release sorts below its release; two pre-releases compare as strings. */
export function compareSemver(a: Semver, b: Semver): number {
  for (const k of ["major", "minor", "patch"] as const) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
  if (a.pre === b.pre) return 0;
  if (a.pre === undefined) return 1;
  if (b.pre === undefined) return -1;
  return a.pre < b.pre ? -1 : 1;
}

export interface ClientId {
  name: string;
  version: Semver;
}

const CLIENT = /^([A-Za-z][A-Za-z0-9-]{0,31})\/(\S+)$/;

/** Parse `name/semver` (name: letters of either case, digits, `-`, at most 32, starting with a letter; 06 does not require lower-case). Undefined when malformed. */
export function parseClientHeader(value: string): ClientId | undefined {
  const m = CLIENT.exec(value);
  if (!m) return undefined;
  const version = parseSemver(m[2]!);
  return version ? { name: m[1]!, version } : undefined;
}

export interface VersionGateInput {
  /** Raw `X-Protocol-Version` header value, absent = undefined. */
  protocolVersion?: string;
  /** Raw `X-Wolfpack-Client` header value, absent = undefined. */
  client?: string;
  /** The hub's minimum client version setting (semver). Unset = no floor. */
  minClientVersion?: string;
}

export type VersionGateResult =
  | { ok: true; client?: ClientId }
  | { ok: false; code: Extract<V1ErrorCode, "invalid_request" | "version_mismatch">; message: string; details?: Record<string, string | number> };

/** The gate. Order: protocol version, then the client header's shape, then the floor. */
export function checkVersionGate(input: VersionGateInput): VersionGateResult {
  if (input.protocolVersion !== undefined) {
    if (!/^\d+$/.test(input.protocolVersion)) return { ok: false, code: "invalid_request", message: `${PROTOCOL_HEADER} must be an integer` };
    const v = Number(input.protocolVersion);
    if (v !== PROTOCOL_VERSION) {
      return { ok: false, code: "version_mismatch", message: `protocol version ${v} is not supported, the hub speaks ${PROTOCOL_VERSION}`, details: { supported: PROTOCOL_VERSION, received: v } };
    }
  }
  if (input.client === undefined) return { ok: true };
  const client = parseClientHeader(input.client);
  if (!client) return { ok: false, code: "invalid_request", message: `${CLIENT_HEADER} must be name/semver, e.g. wolfpack-cli/1.2.3` };
  const floor = input.minClientVersion === undefined ? undefined : parseSemver(input.minClientVersion);
  if (floor && compareSemver(client.version, floor) < 0) {
    return { ok: false, code: "version_mismatch", message: `client ${client.name} ${client.version.major}.${client.version.minor}.${client.version.patch}${client.version.pre ? `-${client.version.pre}` : ""} is older than the minimum ${input.minClientVersion}`, details: { minClientVersion: input.minClientVersion! } };
  }
  return { ok: true, client };
}
