/**
 * Test helper: boot a real wolf (real sqlite + pi-durable, /v1 over HTTP) on a temp den with a scripted model
 * provider and optional extra generation hooks. Importable by any test; not part of the shipped surface.
 */
import { wolfApi, type WolfApi } from "./v1-helpers.js";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineExtension, defineTask, GenerationTask, hook, type Extension } from "@earendil-works/pi-durable";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { createFocusStore } from "../adapters/focus-store.js";
import { type ThreadEvent } from "@wolfpack/client";
import { createScriptedModel, type FauxResponseStep, type ScriptedModel } from "./scripted-model.js";
import { startWolf, type ExtensionRuntime, type RunningWolf, type StartWolfOptions } from "../run.js";

interface AfterResponseCall {
  message: AssistantMessage;
  /** pi-durable conversation id as the hook sees it (api.conversationId). */
  conversationId: string;
  taskId: string;
}

export interface TestWolfOptions {
  script: FauxResponseStep[];
  extraModels?: string[];
  tokensPerSecond?: number;
  hooks?: {
    afterResponse?: (call: AfterResponseCall) => void | Promise<void>;
    /** Runs before a handoff records the opener on a feature thread; throw to fail just that save. */
    beforeOpenerSave?: (threadId: string) => void | Promise<void>;
    /** Extra raw pi-durable extensions (tools, hooks) installed beside the coding tools. */
    extensions?: Extension[] | ((rt: ExtensionRuntime) => Extension[]);
  };
  /** Give the home thread a focus (workspace "demo") so it may spawn: spawning from home needs a workspace. Default true. */
  homeFocus?: boolean;
  name?: string;
  /** The wolf's workspace (home cwd). Default: a `work` dir under the root. */
  workspace?: string;
  /** Extra top-level wolf.yaml text appended after `name` / `workspace` (e.g. a `sandbox:` block). */
  yaml?: string;
  /** Boot over an existing root (a restart): it is reused, and `stop()` leaves it in place. Default: a fresh temp root, removed on stop. */
  root?: string;
  /** Extra env for the wolf (e.g. WOLFPACK_SUBAGENT_SLOTS / WOLFPACK_SUBAGENT_HOST_MAX to share a slot dir between test wolves). */
  env?: Record<string, string>;
  /** Spy for the model provider's per-conversation release (called with the conversation's provider session id). */
  modelRelease?: (sessionId: string) => void;
  /** Replaces the librarian sweep's tick (a librarian wolf only). */
  sweepTick?: StartWolfOptions["sweepTick"];
  usageIngest?: StartWolfOptions["usageIngest"];
  usageIngestDebounceMs?: number;
  usageLedgerDir?: string;
  usagePriceOverride?: StartWolfOptions["usagePriceOverride"];
  log?: (line: string) => void;
  serviceNetwork?: StartWolfOptions["serviceNetwork"];
  services?: StartWolfOptions["services"];
}

export interface TestWolf {
  /** The wolf's root dir (wolf.yaml, models.json, the den). */
  root: string;
  url: string;
  /** Thread id of the home conversation, e.g. "testwolf/home". */
  home: string;
  wolf: RunningWolf;
  client: WolfApi;
  scripted: ScriptedModel;
  /** Every afterResponse seen (recorded even when no hook is given). */
  afterResponse: AfterResponseCall[];
  /** Submit on the home thread and resolve with its events once the turn ends. */
  submit(text: string): Promise<ThreadEvent[]>;
  stop(): Promise<void>;
}

export async function startTestWolf(opts: TestWolfOptions): Promise<TestWolf> {
  const name = opts.name ?? "testwolf";
  const root = opts.root ?? mkdtempSync(join(tmpdir(), "test-wolf-"));
  const scripted = createScriptedModel(opts.script, opts.extraModels, opts.tokensPerSecond);
  const tier = { model: scripted.modelId, modelSource: "default", provider: scripted.provider, piModel: `${scripted.provider}/${scripted.modelId}` };
  writeFileSync(
    join(root, "models.json"),
    JSON.stringify({
      location: "local",
      transport: "api",
      transportSource: "default",
      tiers: { main: tier, smart: tier, fast: tier },
      steps: {},
      warnings: [],
    }),
  );
  mkdirSync(join(root, "work"), { recursive: true });
  writeFileSync(join(root, "wolf.yaml"), `name: ${name}\ncwd: ${opts.workspace ?? join(root, "work")}\n${opts.yaml ?? ""}`);

  const afterResponse: AfterResponseCall[] = [];
  const recorder = defineExtension({
    name: "test-wolf-recorder",
    hooks: [
      hook(GenerationTask, {
        afterResponse: async (message, api) => {
          const call = { message, conversationId: String(api.conversationId), taskId: String(api.taskId) };
          afterResponse.push(call);
          await opts.hooks?.afterResponse?.(call);
        },
      }),
    ],
  });

  let wolf: RunningWolf;
  try {
    wolf = await startWolf({
      configPath: join(root, "wolf.yaml"),
      env: { WOLFPACK_MODELS_FILE: join(root, "models.json"), ...(opts.env ?? {}) },
      home: root,
      models: scripted.models,
      ...(opts.modelRelease ? { modelRelease: opts.modelRelease } : {}),
      ...(opts.sweepTick ? { sweepTick: opts.sweepTick } : {}),
      ...(opts.usageIngest ? { usageIngest: opts.usageIngest } : {}),
      ...(opts.usageIngestDebounceMs !== undefined ? { usageIngestDebounceMs: opts.usageIngestDebounceMs } : {}),
      ...(opts.usageLedgerDir ? { usageLedgerDir: opts.usageLedgerDir } : {}),
      ...(opts.usagePriceOverride ? { usagePriceOverride: opts.usagePriceOverride } : {}),
      ...(opts.log ? { log: opts.log } : {}),
      ...(opts.serviceNetwork ? { serviceNetwork: opts.serviceNetwork } : {}),
      ...(opts.services ? { services: opts.services } : {}),
      ...(opts.hooks?.beforeOpenerSave ? { beforeOpenerSave: opts.hooks.beforeOpenerSave } : {}),
      extraExtensions: (rt) => {
        const extra = opts.hooks?.extensions;
        return [recorder, ...(typeof extra === "function" ? extra(rt) : (extra ?? []))];
      },
    });
  } catch (e) {
    if (!opts.root) rmSync(root, { recursive: true, force: true });
    throw e;
  }
  const client = wolfApi(wolf.url);
  const home = `${name}/home`;
  if (opts.homeFocus !== false) createFocusStore(wolf.config.den).set(home, { workspace: "demo", since: new Date().toISOString() });
  return {
    root,
    url: wolf.url,
    home,
    wolf,
    client,
    scripted,
    afterResponse,
    async submit(text) {
      await client.submit(home, text, { whenBusy: "reject" });
      const events: ThreadEvent[] = [];
      for await (const e of client.watchTurn(home)) events.push(e);
      return events;
    },
    async stop() {
      await wolf.close();
      if (!opts.root) rmSync(root, { recursive: true, force: true });
    },
  };
}

/** A task that sleeps forever: a live owner for a task-owned (subagent-style) conversation. */
export const Park = defineTask<Record<string, never>, { phase: "park" }, null>({
  name: "test.park",
  version: 1,
  initial: () => ({ phase: "park" }),
  phases: {
    park: async (_task, runtime, c) => runtime.sleepUntil(runtime.now() + 1e12, { phase: "park" }, c),
  },
  abort: async (_task, runtime, c) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), c),
});
export const parkExtension = defineExtension({ name: "test-park", tasks: [Park] });
