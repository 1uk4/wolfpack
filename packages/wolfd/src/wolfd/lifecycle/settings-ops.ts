/**
 * Thread settings and model views: model picks, persisted settings and the auto-ship mirror. Split from focus-ops.ts.
 */
import { resolveThreadSettings, type ThreadSettings, type ThreadSettingsResponse } from "@wolfpack/protocol";
import { memory } from "../adapters/memory.js";
import { hub as hubPort } from "../adapters/hub.js";
import { HttpError } from "../http-error.js";
import { ThreadRuntime } from "../threads/thread.js";
import { effectiveThreadModel, providerRegistered, providersInUse } from "../threads/thread-model-resolve.js";
import { saveHomeSettings, setThreadSettings } from "../threads/threads.js";
import type { WolfServerOptions } from "./options.js";
const { writeThreadAutonomy } = memory();

export interface SettingsOpsDeps {
  name: string;
  opts: WolfServerOptions;
}

/** A thread's settings and model views: what the thread routes read and write about one thread's settings. */
export class SettingsOps {
  constructor(private readonly d: SettingsOpsDeps) {}

  /** A thread's model must be a coding chat model the hub lists and this wolf's machine can call. Asks the hub as the wolf; with no hub reachable the pick is refused (502), never stored unchecked. */
  async assertPickableModel(m: { provider: string; id: string }): Promise<void> {
    const hub = hubPort().work(this.d.opts.work ?? {}, 5000, this.d.name);
    if (!hub) throw new HttpError("engine_error", "this wolf has no hub configured, so the model cannot be checked");
    let rows;
    try {
      rows = (await hub.models.list({ query: { wolf: this.d.name } })).models;
    } catch (e) {
      throw new HttpError("engine_error", `could not check the model with the hub: ${e instanceof Error ? e.message : String(e)}`);
    }
    const row = rows.find((r) => r.provider === m.provider && r.id === m.id);
    if (!row) throw new HttpError("invalid_request", `${m.provider}/${m.id} is not in the model catalog`);
    if (row.kind !== "chat" || !row.codingChat) throw new HttpError("invalid_request", `${m.provider}/${m.id} cannot drive a coding thread`);
    if (row.reachable === undefined)
      throw new HttpError(
        "invalid_request",
        `the hub did not say whether ${m.provider}/${m.id} is reachable from this wolf's machine (hub too old to check reachability)`,
      );
    if (row.reachable !== true)
      throw new HttpError("invalid_request", `${m.provider}/${m.id} is not reachable from this wolf's machine${row.reason ? ` (${row.reason})` : ""}`);
  }

  /** The model the thread's turns run on and whether the stored pick was passed over (extra fields beside `model`). */
  effectiveModelView(t: ThreadRuntime, stored: { provider: string; id: string } | null): { effective?: { provider: string; id: string }; fallback?: boolean } {
    const tier = t.settings.tier;
    const modelId = this.d.opts.tierModels?.[tier];
    const provider = this.d.opts.tierProviders?.[tier];
    if (!modelId || !provider) return {};
    const r = effectiveThreadModel({ stored, tier: { provider, modelId }, registered: providerRegistered(providersInUse(this.d.opts.tierProviders)) });
    return { effective: { provider: r.model.provider, id: r.model.modelId }, fallback: r.fallback };
  }

  settingsResponse(t: ThreadRuntime): ThreadSettingsResponse {
    const models = this.d.opts.tierModels;
    return { ...resolveThreadSettings(t.settings), ...(models ? { models } : {}) };
  }

  /** Persist a thread's settings: on its registry entry (feature), else in the home settings file. */
  persistSettings(t: ThreadRuntime, s: ThreadSettings): void {
    const den = this.d.opts.den;
    if (!den) return;
    if (t.summary.kind === "home") saveHomeSettings(den, s);
    else if (!setThreadSettings(den, t.summary.id, s, (e) => this.d.opts.onError?.(e)))
      throw new HttpError("invalid_request", `thread ${t.summary.id} keeps no settings`);
  }

  /**
   * The extension reads a conversation's auto-ship flag from a file next to its binding (the registry here is wolfd's own
   * copy); written at boot and on every change, so task_done decides per thread, per call.
   */
  mirrorAutoShip(t: ThreadRuntime): void {
    const den = this.d.opts.den;
    if (!den || t.isChild || !/^\d+$/.test(t.conv.id)) return;
    try {
      writeThreadAutonomy(den, Number(t.conv.id), t.settings.autonomy);
    } catch (e) {
      this.d.opts.onError?.(e);
    }
  }
}
