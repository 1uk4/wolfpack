/**
 * The hub's work items through the SDK for wolfd's readers and notes (F7-11). `work.endpoint` / WORK_ENDPOINT is the hub's base
 * URL and `work.token` a Bearer token (no other credential header exists). On the shared host token the wolf is named with the
 * `X-Wolf` hint, which the hub validates against the token's host; a per-wolf token sends none (decision 0043). Unconfigured: `undefined`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createV1Client, type V1Api } from "@wolfpack/client";

/** The token in use and where it came from: `perWolf` is true only for the wolf's own credential (its actor comes from the token). */
export interface WolfTokenSource { token: string; perWolf: boolean }

function readTrimmed(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8").trim() || undefined;
  } catch {
    return undefined; // no such credential
  }
}

/**
 * The wolf's Bearer token (decisions/0004, 0043). Never from wolf.yaml or argv. First hit wins:
 *   1. WORK_ENDPOINT and WORK_TOKEN both set: the explicit pair (a sandboxed wolf's local Work server must not get the host's
 *      credential). Shared token: `perWolf` false.
 *   2. The per-wolf credential `$CREDENTIALS_DIRECTORY/wolfpack-token`, or the file named by WOLFPACK_TOKEN_FILE (the CLI's
 *      lookup order in packages/cli tokens.ts; the harness does not depend on the CLI, so the two reads are repeated here). `perWolf` true.
 *   3. WORK_TOKEN alone: shared, `perWolf` false.
 * Undefined when none is set.
 */
export function wolfToken(env: Record<string, string | undefined> = process.env): WolfTokenSource | undefined {
  const shared = env.WORK_TOKEN?.trim() || undefined;
  if (shared && env.WORK_ENDPOINT?.trim()) return { token: shared, perWolf: false };
  const own = (env.CREDENTIALS_DIRECTORY ? readTrimmed(join(env.CREDENTIALS_DIRECTORY, "wolfpack-token")) : undefined)
    ?? (env.WOLFPACK_TOKEN_FILE ? readTrimmed(env.WOLFPACK_TOKEN_FILE) : undefined);
  if (own) return { token: own, perWolf: true };
  return shared ? { token: shared, perWolf: false } : undefined;
}

/**
 * The hub target for a wolf's work writers: endpoint, token, and the `X-Wolf` value to send. A per-wolf token names the actor,
 * so `wolf` is null (no header); on the shared WORK_TOKEN it is the wolf's name (decision 0043). Writers take `wolf: null` as "send none".
 */
export function wolfWorkIdentity(env: Record<string, string | undefined>, wolfName: string | undefined): { endpoint: string; token: string; wolf: string | null | undefined } {
  const t = wolfToken(env);
  return { endpoint: env.WORK_ENDPOINT ?? "", token: t?.token ?? "", wolf: t?.perWolf ? null : wolfName };
}

/** `perWolf`: the token is the wolf's own, so no X-Wolf is sent (decision 0043). */
export interface WorkHubConfig { endpoint?: string; token?: string; perWolf?: boolean }

export function workHub(work: WorkHubConfig, timeoutMs: number, wolf: string | undefined = process.env.WOLF_NAME): V1Api | undefined {
  const baseUrl = (work.endpoint ?? "").trim().replace(/\/+$/, "");
  if (!baseUrl || !work.token) return undefined;
  return createV1Client({
    baseUrl,
    token: work.token,
    client: "wolfd/1.0.0",
    requestTimeoutMs: timeoutMs,
    fetch: (url, init) => fetch(url, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), ...(wolf && !work.perWolf ? { "X-Wolf": wolf } : {}) } }),
  });
}
