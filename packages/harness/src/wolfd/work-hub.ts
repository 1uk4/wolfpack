/**
 * The hub's work items through the SDK for wolfd's readers and notes (F7-11). `work.endpoint` / WORK_ENDPOINT is the hub's base
 * URL and `work.token` the host's token (a Bearer token; no other credential header exists). The wolf is named with the `X-Wolf`
 * hint, which the hub validates against the token's host. Unconfigured: `undefined`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createV1Client, type V1Api } from "@wolfpack/client";

/**
 * The wolf's Bearer token: the service credential `$CREDENTIALS_DIRECTORY/wolfpack-token` first, then `WORK_TOKEN`. Never from
 * wolf.yaml or argv. Undefined when neither is set.
 */
export function wolfToken(env: Record<string, string | undefined> = process.env): string | undefined {
  const dir = env.CREDENTIALS_DIRECTORY;
  if (dir) {
    try {
      const t = readFileSync(join(dir, "wolfpack-token"), "utf8").trim();
      if (t) return t;
    } catch { /* no credential file: fall back to the environment */ }
  }
  return env.WORK_TOKEN?.trim() || undefined;
}

export interface WorkHubConfig { endpoint?: string; token?: string }

export function workHub(work: WorkHubConfig, timeoutMs: number, wolf: string | undefined = process.env.WOLF_NAME): V1Api | undefined {
  const baseUrl = (work.endpoint ?? "").trim().replace(/\/+$/, "");
  if (!baseUrl || !work.token) return undefined;
  return createV1Client({
    baseUrl,
    token: work.token,
    client: "wolfd/1.0.0",
    requestTimeoutMs: timeoutMs,
    fetch: (url, init) => fetch(url, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), ...(wolf ? { "X-Wolf": wolf } : {}) } }),
  });
}
