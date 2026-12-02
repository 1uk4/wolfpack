/**
 * RemoteBackend — wolves on a VPS, managed through that host's agent.
 * Thin adapter over AgentClient into the WolfBackend contract.
 */

import { createRequire } from "node:module";
import { createMachineOps } from "@wolfpack/client";
import { AgentClient } from "../agent-client.js";
import type { HostEntry } from "../config.js";
import type {
  WolfBackend,
  WolfSummary,
  WolfStatusInfo,
  LogOptions,
} from "./types.js";

/** This CLI's own version (src/backend and dist/backend both sit two levels under the package root). */
const CLI_VERSION = ((): string => {
  try { return (createRequire(import.meta.url)("../../package.json") as { version?: string }).version ?? "0.0.0"; } catch { return "0.0.0"; }
})();

export class RemoteBackend implements WolfBackend {
  private client: AgentClient;
  private hostEntry: HostEntry;

  constructor(
    readonly host: string,
    hostEntry: HostEntry,
  ) {
    this.client = new AgentClient(hostEntry);
    this.hostEntry = hostEntry;
  }

  async list(): Promise<WolfSummary[]> {
    const result = (await this.client.listWolves()) as {
      wolves: Array<{
        id: string;
        name: string;
        runtime: string;
        profile?: string;
        active: boolean;
        serviceState: string;
      }>;
    };
    return (result.wolves ?? []).map((w) => {
      const raw = w as Record<string, unknown>;
      const bundle = raw.bundle as
        | { extensions?: Array<{ key: string; hash: string }>; modelTableHash?: string }
        | undefined;
      const bundleHashes: Record<string, string> = {};
      for (const e of bundle?.extensions ?? []) {
        bundleHashes[e.key] = e.hash;
      }
      return {
        id: w.id,
        name: w.name,
        host: this.host,
        runtime: w.runtime,
        profile: w.profile,
        domains: raw.domains as string[] | undefined,
        status: w.active ? "active" : w.serviceState,
        bundleHashes: Object.keys(bundleHashes).length ? bundleHashes : undefined,
        modelConfig: { transport: raw.transport, models: raw.models },
        modelTableHash: bundle?.modelTableHash,
      };
    });
  }

  async status(nameOrId: string): Promise<WolfStatusInfo> {
    const s = (await this.client.wolfStatus(nameOrId)) as Record<string, unknown>;
    const manifest = s.bundle as
      | {
          extensions?: Array<{ key: string; name: string; version: string; hash: string }>;
          modelTableHash?: string;
        }
      | undefined;
    return {
      id: String(s.id),
      name: String(s.name),
      host: this.host,
      runtime: String(s.runtime),
      active: !!s.active,
      serviceState: String(s.serviceState ?? "unknown"),
      since: s.since as string | undefined,
      error: s.error as string | undefined,
      bundle: manifest?.extensions,
      domains: s.domains as string[] | undefined,
      modelConfig: { transport: s.transport, models: s.models },
      modelTableHash: manifest?.modelTableHash,
    };
  }

  /** Logs go through the SDK, which talks to this host's agent (work-wolfpack-pIPcly2). */
  private ops(pollMs?: number) {
    const baseUrl = `http://${this.hostEntry.address}:${this.hostEntry.port}`;
    return createMachineOps({ agents: { [this.host]: { baseUrl, apiKey: this.hostEntry.apiKey } }, client: `wolfpack-cli/${CLI_VERSION}`, ...(pollMs !== undefined ? { pollMs } : {}) });
  }

  async logs(nameOrId: string, opts: LogOptions): Promise<string[]> {
    const out: string[] = [];
    for await (const l of this.ops().logs({ machine: this.host, wolf: nameOrId, lines: opts.lines ?? 100 })) out.push(l);
    return out;
  }

  async follow(
    nameOrId: string,
    onLine: (line: string) => void,
    lines: number,
    opts: { signal?: AbortSignal; pollMs?: number } = {},
  ): Promise<void> {
    for await (const l of this.ops(opts.pollMs).logs({ machine: this.host, wolf: nameOrId, lines, follow: true }, { ...(opts.signal ? { signal: opts.signal } : {}) })) onLine(l);
  }

  async restart(nameOrId: string): Promise<void> {
    await this.client.restartWolf(nameOrId);
  }

  async remove(nameOrId: string): Promise<void> {
    await this.client.removeWolf(nameOrId);
  }
}
