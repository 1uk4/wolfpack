/**
 * The hub's work items through the SDK for wolfd's readers and notes (F7-11). `work.endpoint` / WORK_ENDPOINT is the hub's base
 * URL and `work.token` a Bearer token (no other credential header exists). On the shared host token the wolf is named with the
 * `X-Wolf` hint, which the hub validates against the token's host; a per-wolf token sends none (decision 0043). Unconfigured: `undefined`.
 */
import { createV1Client, type V1Api } from "@wolfpack/client";

export { wolfToken, wolfWorkIdentity, type WolfTokenSource } from "@wolfpack/client/node";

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
