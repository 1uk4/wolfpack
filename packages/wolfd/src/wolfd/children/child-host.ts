/**
 * Wires the Children supervisor into the thread registry: attaching and detaching child threads, change sets and wolf events.
 */
import { memory } from "../adapters/memory.js";
import { FocusClassifier } from "../focus/classifier.js";
import { workspace } from "../adapters/workspace.js";
import { ThreadRuntime, type WolfEventDraft } from "../threads/thread.js";
import { createChildren, type Children } from "./children.js";
import { loadThreads } from "../threads/threads.js";
import type { WolfServerOptions } from "../lifecycle/options.js";
import type { ThreadRegistry } from "../threads/thread-registry.js";
import type { WorkspaceWiring } from "../workspace/workspace-wiring.js";
import type { FocusStore } from "../ports/focus-store.js";
import type { FeatureHandoff } from "../threads/feature-handoff.js";

export interface SubagentHostDeps {
  name: string;
  opts: WolfServerOptions;
  settleMs: number;
  threads: Map<string, ThreadRuntime>;
  emit(draft: WolfEventDraft): void;
  registry: ThreadRegistry;
  classifier(): FocusClassifier | undefined;
  ws: WorkspaceWiring;
  handoff: FeatureHandoff;
  focusStore: FocusStore;
  holdsStart?(parentThreadId: string): boolean;
  parked?(childThreadId: string): boolean;
}

/** The sub-agent manager with wolfd's seams: sub-agents are threads in the registry, with their own change sets. Undefined without subagents options and a den. */
export function wireChildren(deps: SubagentHostDeps): Children | undefined {
  const opts = deps.opts;
  if (opts.subagents && opts.den) {
    const { bridge, ...sub } = opts.subagents;
    const manager = createChildren(
      {
        name: deps.name,
        den: opts.den,
        childSet: deps.registry.childSet!,
        summaryEnv: deps.registry.summaryEnv!,
        ledger: deps.registry.ledger!,
        focus: deps.focusStore,
        settleMs: deps.settleMs,
        holdsStart: deps.holdsStart,
        parked: deps.parked,
        thread: (id) => deps.threads.get(id),
        knownThread: (id) => deps.threads.has(id) || (opts.den ? loadThreads(opts.den).some((t) => t.id === id) : false),
        threadOfConversation: (cid) => [...deps.threads.values()].find((t) => t.conv.id === cid),
        attachChild: async (summary, conv) => {
          const t = deps.registry.makeThread(summary, conv);
          try {
            await t.attach();
          } catch (e) {
            deps.threads.delete(summary.id);
            await t.close().catch(() => {});
            throw e;
          }
          return t;
        },
        detachChild: async (id) => {
          const t = deps.threads.get(id);
          t?.closeAsChild(); // Only discard/close supersedes a child's cards (a stopped or failed child keeps them; answering resumes it).
          void deps
            .classifier()
            ?.drop(id)
            .catch(() => undefined);
          deps.threads.delete(id);
          deps.registry.childSet?.dormant.delete(id);
          // A resumed child opens a fresh set; one it shared with its parent (same root) is the parent's to close.
          deps.ws.releaseSet(id);
          await t?.close();
        },
        emitWolf: (d) => deps.emit(d),
        onError: (e) => deps.opts.onError?.(e),
        featureComplete: (t, featureId) => deps.handoff.endOfFeature(t, featureId),
      },
      {
        ...sub,
        workStage:
          sub.workStage ??
          (async (id) => {
            const r = await memory().fetchWorkItem(id, deps.opts.work ?? {});
            return r.kind === "ok" ? r.item.stage : undefined;
          }),
      },
    );
    if (bridge) {
      bridge.manager = manager;
      bridge.recordUsage = (cid, n) => deps.registry.recordUsage(cid, n);
    }
    return manager;
  }
  return undefined;
}
