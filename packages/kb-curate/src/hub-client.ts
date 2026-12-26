/**
 * A small hub client for the wolfpack-kb CLI, used only when a running hub owns the store (work-wolfpack-O8OuSQ8, ADR 0011).
 *
 * Credentials (nothing new is stored):
 *   url    KB_HUB_URL, else `hubUrl` of workerd's hub.json (`$WORKERD_CONFIG_DIR` or `~/.wolfpack/workerd/hub.json`, the file `workerd pair` writes).
 *   token  KB_OWNER_TOKEN (an owner device token). The hub.json token is used ONLY when the URL also comes from hub.json: a token is never
 *          sent to a URL it was not issued for. With KB_HUB_URL set, KB_OWNER_TOKEN is required. A paired worker token is not an owner: the
 *          hub answers 403 and the CLI says to set KB_OWNER_TOKEN. The token is never printed.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { workerdConfigDir } from "@wolfpack/client/node";

export interface HubCreds {
  url: string;
  token: string;
}

export function resolveHubCreds(env: NodeJS.ProcessEnv = process.env): HubCreds {
  let file: { hubUrl?: string; token?: string } = {};
  try {
    file = JSON.parse(readFileSync(join(workerdConfigDir(env), "hub.json"), "utf8"));
  } catch {
    /* unpaired: only the env can name the hub */
  }
  const url = env.KB_HUB_URL || file.hubUrl;
  if (env.KB_HUB_URL && !env.KB_OWNER_TOKEN)
    throw new Error("KB_HUB_URL is set, so KB_OWNER_TOKEN is required: the paired token in hub.json is only sent to the hub it was issued for");
  const token = env.KB_OWNER_TOKEN || (env.KB_HUB_URL ? undefined : file.token);
  if (!url || !token) throw new Error("no hub credentials: set KB_HUB_URL and KB_OWNER_TOKEN, or pair this machine (workerd pair) so hub.json names the hub");
  return { url: url.replace(/\/+$/, ""), token };
}

export class HubCallError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body: unknown,
  ) {
    super(message);
  }
}

/** POST JSON to the hub. A non-2xx answer throws HubCallError with the hub's message. */
export async function hubPost<T>(creds: HubCreds, path: string, body: unknown, f: typeof fetch = fetch): Promise<T> {
  let res: Response;
  try {
    res = await f(creds.url + path, {
      method: "POST",
      headers: { Authorization: `Bearer ${creds.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    throw new HubCallError(0, `cannot reach the hub at ${creds.url} (${e instanceof Error ? e.message : e})`, null);
  }
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  if (!res.ok) {
    const msg = typeof json === "object" && json && "message" in json ? String((json as { message: unknown }).message) : text.slice(0, 200);
    throw new HubCallError(
      res.status,
      `the hub answered ${res.status}${res.status === 403 ? " (this needs an owner token: set KB_OWNER_TOKEN)" : ""}: ${msg}`,
      json,
    );
  }
  return json as T;
}
