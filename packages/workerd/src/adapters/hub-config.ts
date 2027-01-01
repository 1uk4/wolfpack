/** Hub pairing for workerd: `workerd pair <hub-url> <code>` trades a code for a worker token and stores it in hub.json (0600). */
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { PairResponseSchema } from "@wolfpack/protocol";
import { workerdConfigDir as resolveWorkerdConfigDir } from "@wolfpack/client/node";

export interface HubConfig {
  hubUrl: string;
  token: string;
  hostId: string;
}

/** The env every wolfd gets: the hub host id as WOLFPACK_MACHINE_ID (the usage machine stamp, ADR 0018) when paired; an explicit value wins. */
export function withMachineId(env: NodeJS.ProcessEnv, hub: Pick<HubConfig, "hostId"> | undefined): NodeJS.ProcessEnv {
  if (!hub?.hostId || env.WOLFPACK_MACHINE_ID?.trim()) return env;
  return { ...env, WOLFPACK_MACHINE_ID: hub.hostId };
}

/**
 * A joined machine's wolves reach the hub KB and the Work API with this machine's worker token (work-wolfpack-ZGWxUy5): in hub-KB mode
 * (workerd's own WOLFPACK_HUB_KB=1, which `wolfpack join` writes into the service) each wolfd gets WOLFPACK_HUB_URL / WOLFPACK_HUB_TOKEN and
 * WORK_ENDPOINT / WORK_TOKEN from hub.json. Off outside hub-KB mode, so a machine whose wolves carry their own tokens is untouched; a value
 * already in the env wins, one key at a time (a hand-set WORK_TOKEN stays).
 * Risk: any process a wolf runs can read the machine's worker token, which reaches the pack's KB and Work API; opt out by setting your own token or turning hub-KB off.
 */
export function withHubEnv(env: NodeJS.ProcessEnv, hub: Pick<HubConfig, "hubUrl" | "token"> | undefined): NodeJS.ProcessEnv {
  if (!hub?.hubUrl || !hub.token || !/^(1|true|yes|on)$/i.test((env.WOLFPACK_HUB_KB ?? "").trim())) return env;
  const fill: Record<string, string> = { WOLFPACK_HUB_URL: hub.hubUrl, WOLFPACK_HUB_TOKEN: hub.token, WORK_ENDPOINT: hub.hubUrl, WORK_TOKEN: hub.token };
  const out = { ...env };
  for (const [k, v] of Object.entries(fill)) if (!out[k]?.trim()) out[k] = v;
  return out;
}

/** Hands the pack's `usage.prices` to each wolfd as JSON in WOLFPACK_USAGE_PRICES (wolfd has no hub access); an explicit value wins. */
export function withUsagePrices(env: NodeJS.ProcessEnv, pack: unknown): NodeJS.ProcessEnv {
  const prices = (pack as { usage?: { prices?: unknown } } | null | undefined)?.usage?.prices;
  if (prices === undefined || env.WOLFPACK_USAGE_PRICES?.trim()) return env;
  return { ...env, WOLFPACK_USAGE_PRICES: JSON.stringify(prices) };
}

export function withOwnerTimezone(env: NodeJS.ProcessEnv, pack: unknown): NodeJS.ProcessEnv {
  const tz = (pack as { timezone?: unknown } | null | undefined)?.timezone;
  if (typeof tz !== "string" || env.WOLFPACK_OWNER_TIMEZONE?.trim()) return env;
  return { ...env, WOLFPACK_OWNER_TIMEZONE: tz };
}

/** ~/.wolfpack/workerd (the ~/.wolfpack convention), or $WORKERD_CONFIG_DIR. */
export const workerdConfigDir = (): string => resolveWorkerdConfigDir();
export const hubConfigFile = (dir = workerdConfigDir()): string => join(dir, "hub.json");

export function loadHubConfig(dir?: string): HubConfig | undefined {
  let raw: string;
  try {
    raw = readFileSync(hubConfigFile(dir), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined; // unpaired
    throw new Error(`cannot read ${hubConfigFile(dir)}: ${(e as Error).message}`);
  }
  const j = JSON.parse(raw) as Partial<HubConfig>;
  if (typeof j.hubUrl !== "string" || typeof j.token !== "string" || typeof j.hostId !== "string")
    throw new Error(`${hubConfigFile(dir)} is invalid (need hubUrl, token, hostId)`);
  return { hubUrl: j.hubUrl, token: j.token, hostId: j.hostId };
}

export function saveHubConfig(cfg: HubConfig, dir?: string): string {
  const file = hubConfigFile(dir);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
  return file;
}

/** A warning when the hub URL is plain http to a non-loopback host (the token and pairing code cross the network in clear). */
export function insecureHubWarning(hubUrl: string): string | undefined {
  try {
    const u = new URL(hubUrl);
    const loopback = u.hostname === "localhost" || u.hostname === "[::1]" || u.hostname === "::1" || /^127\./.test(u.hostname);
    if (u.protocol === "http:" && !loopback) return `warning: ${u.origin} is plain http; the worker token would travel unencrypted (use https)`;
  } catch {
    /* an invalid URL fails later with a clearer error */
  }
  return undefined;
}

export interface PairOptions {
  warn?: (m: string) => void;
  dir?: string;
  label?: string;
  fetch?: typeof fetch;
}

/** POST /v1/pair as a worker; stores and returns the config. The host id comes from the code (bound at `hubd pair --host-id`). */
export async function pairWithHub(hubUrl: string, code: string, opts: PairOptions = {}): Promise<HubConfig> {
  const warning = insecureHubWarning(hubUrl);
  if (warning) (opts.warn ?? ((m: string) => console.warn(`workerd: ${m}`)))(warning);
  const base = hubUrl.replace(/\/+$/, "");
  const res = await (opts.fetch ?? fetch)(`${base}/v1/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, label: (opts.label ?? hostname()).slice(0, 64), kind: "worker" }),
  });
  const body = (await res.json().catch(() => ({}))) as { message?: string };
  if (!res.ok) throw new Error(`pairing failed (${res.status}): ${body.message ?? "unknown error"}`);
  const p = PairResponseSchema.parse(body);
  if (!p.hostId) throw new Error("pairing failed: the code is not bound to a host id (mint it with `hubd pair --kind worker --host-id <id>`)");
  const cfg = { hubUrl: base, token: p.token, hostId: p.hostId };
  saveHubConfig(cfg, opts.dir);
  return cfg;
}
