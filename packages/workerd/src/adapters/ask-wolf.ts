import { WolfLimitsSchema, WolfUsageSchema } from "@wolfpack/protocol";
import type { WolfUsageSource } from "@wolfpack/usage";
import type { WolfLimitsSource } from "../ports/wolf-limits.js";
import { getJson } from "./socket.js";

export interface AskableWolves {
  configs(): { identity: { name: string } }[];
  upstream(name: string): string | undefined;
}

const MAX_ANSWER_BYTES = 32 * 1024 * 1024;

export async function askWolf(wolves: AskableWolves, name: string, path: string, timeoutMs: number): Promise<unknown> {
  const url = wolves.upstream(name);
  if (!url) throw new Error(`wolf ${name} is not online`);
  return getJson(url, `/v1/wolves/${encodeURIComponent(name)}/${path}`, timeoutMs, MAX_ANSWER_BYTES);
}

export function wolfUsageSource(wolves: AskableWolves, machine: string, timeoutMs = 30_000): WolfUsageSource {
  return {
    names: () => wolves.configs().map((c) => c.identity.name),
    usage: async (name) => WolfUsageSchema.parse(await askWolf(wolves, name, `usage?machine=${encodeURIComponent(machine)}`, timeoutMs)),
  };
}

export function wolfLimitsSource(wolves: AskableWolves, timeoutMs = 25_000): WolfLimitsSource {
  return {
    names: () => wolves.configs().map((c) => c.identity.name),
    limits: async (name) => WolfLimitsSchema.parse(await askWolf(wolves, name, "limits", timeoutMs)).readings,
  };
}
