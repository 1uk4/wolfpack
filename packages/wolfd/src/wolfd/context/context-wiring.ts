/**
 * Builds the WolfdContext the route modules read from the wolfd module objects.
 */
import { type ThreadColor, type WolfSummary } from "@wolfpack/protocol";
import { HttpError } from "../http-error.js";
import type { HandoffRows } from "../cards/handoff-rows.js";
import type { WolfdContext } from "../wolfd-context.js";
import { graduationActionsFor } from "../../memory/actions.js";
import { memory } from "../adapters/memory.js";
import { hub as hubPort } from "../adapters/hub.js";
import { WolfSettingsStore } from "../lifecycle/wolf-settings.js";
import { workspace } from "../adapters/workspace.js";
import type { GitInfo } from "../ports/workspace.js";
import { parallelFolderNotice } from "../workspace/parallel-folder.js";
import { ThreadRuntime } from "../threads/thread.js";
import type { Children } from "../children/children.js";
import { usage } from "../adapters/usage.js";
import { kb } from "../adapters/kb.js";
import type { FocusStore } from "../ports/focus-store.js";
import type { WolfServerOptions } from "../lifecycle/options.js";
import type { WolfEvents } from "../activity/wolf-events.js";
import type { ThreadRegistry } from "../threads/thread-registry.js";
import type { FocusOps } from "../focus/focus-ops.js";
import type { SettingsOps } from "../lifecycle/settings-ops.js";
import { CLOSED_BY_OWNER, type GraduationHost } from "../graduation/graduation-ops.js";
import { createWolfInbox } from "../wolf-messages/wolf-inbox.js";
import type { LoopThreads } from "../loops/loop-thread.js";
import type { FeatureHandoff } from "../threads/feature-handoff.js";
import type { ClassifierOps } from "../focus/classifier-ops.js";
import type { MemoryHost } from "../memory/memory-ops.js";
import type { WorkspaceWiring } from "../workspace/workspace-wiring.js";

export interface ContextModules {
  focusStore: FocusStore;
  name: string;
  host: string;
  opts: WolfServerOptions;
  threads: Map<string, ThreadRuntime>;
  subagents: Children | undefined;
  gitInfo: GitInfo;
  events: WolfEvents;
  registry: ThreadRegistry;
  focus: FocusOps;
  settings: SettingsOps;
  grad: GraduationHost;
  handoff: FeatureHandoff;
  loops: LoopThreads;
  drain?: import("../lifecycle/wolf-drain.js").WolfDrain;
  cls: ClassifierOps;
  mem: MemoryHost;
  ws: WorkspaceWiring;
  checkWolf(name: string): void;
  handoffRows: HandoffRows;
}

/** What the route modules see of this wolfd: the ports plus the module objects, as the WolfdContext the router passes to every handler. */
export function buildContext(m: ContextModules): WolfdContext {
  const { name, opts, threads, registry, focus, settings, grad, handoff, loops, cls, mem, events } = m;
  let store: WolfSettingsStore | undefined;
  const settingsStore = () => (opts.configFile ? (store ??= new WolfSettingsStore(opts.configFile, opts.env, opts.wolfHome)) : undefined);
  return {
    name,
    opts,
    hub: hubPort(),
    workspace: workspace(),
    usage: usage(),
    kb: kb(),
    memory: memory(),
    focusStore: m.focusStore,
    settingsStore,
    subagentCaps: () => m.subagents?.caps(),
    drain: m.drain,
    // The wolf's chosen color is read live from wolf.yaml, so a Settings change shows without a restart.
    wolfSummary: (): WolfSummary => {
      const color = settingsStore()?.color() as ThreadColor | undefined;
      return {
        id: name,
        name,
        host: m.host,
        status: [...threads.values()].some((t) => t.isRunning) ? "busy" : "online",
        librarian: opts.librarian === true,
        kbReadable: opts.kbRoots !== undefined,
        ...(color ? { color } : {}),
      };
    },
    runningThreads: () =>
      [...threads.values()]
        .filter((t) => t.isRunning)
        .map((t) => ({ ...(t.summary.kind === "home" ? {} : { title: t.summary.title }), ...(t.isChild ? { subagent: true as const } : {}) })),
    pendingCards: () => [...threads.values()].flatMap((t) => t.cards.pendingAll()),
    checkThread: (id) => registry.checkThread(id),
    assertOpen: (t) => grad.assertOpen(t),
    answerClassifierCard: (t, callId, answers, tool) => cls.answerClassifierCard(t, callId, answers, tool),
    handoffRows: m.handoffRows,
    checkWolf: m.checkWolf,
    boot: events.boot,
    parallelFolderNotice: (t) => registry.parallelFolderNotice(t),
    classifierOwnerMessage: (id, input) => cls.classifier?.ownerMessage(id, input),
    memoryOps: mem,
    kbRoots: () => mem.kbRoots(),
    graduation: {
      jobs: grad.jobs,
      actions: () => (opts.den ? graduationActionsFor(opts.den) : undefined),
      failure: (e) => grad.graduationFailure(e),
      threadRunningReason: (id) => grad.threadRunningReason(id),
      onGraduationCommand: (id) => grad.onGraduationCommand(id),
    },
    streams: { activity: (req, res, url) => events.activityStream(req, res, url), memory: (req, res) => mem.stream(req, res) },
    ws: m.ws,
    wolfInbox: createWolfInbox({
      den: opts.den,
      // "followUp": after the running turn, never cutting it. origin "agent": held while a card is open.
      submitHome: (text) => registry.home.submit(text, "followUp", [], { origin: "agent" }),
      onError: (e) => opts.onError?.(e),
    }),
    threads: {
      home: () => registry.home,
      subagents: () => m.subagents,
      gitInfo: () => m.gitInfo,
      withWorkspace: (summary) => registry.withWorkspace(summary),
      workspaceOf: (t) => registry.workspaceOf(t),
      openFeature: (id) => handoff.openFeatureThread(id),
      summaries: () => registry.summaries(),
      // Before a thread is used: restore a saved loop run's, or attach a dormant sub-agent's.
      open: async (id) => {
        await m.subagents?.open(id);
        await loops.restore(id);
      },
      startLoop: (a) => loops.start(a),
      draftLoop: (a) => {
        if (!opts.loopDraft) throw new HttpError("engine_error", "this wolf cannot draft loops");
        return opts.loopDraft(a);
      },
      handoff: (open, h) => handoff.handoff(open, h),
      claimHomeCreated: () => registry.claimHomeCreated(),
      settingsResponse: (t) => settings.settingsResponse(t),
      checkFeature: (id) => registry.checkFeatureThread(id),
      closedReasonOf: (w, id) => grad.closedReasonOf(w, id),
      markClosed: (t, reason) => grad.markClosed(t, reason),
      closeByOwner: (t) => void grad.markClosed(t, CLOSED_BY_OWNER),
      persistSettings: (t, st) => settings.persistSettings(t, st),
      mirrorAutoShip: (t) => settings.mirrorAutoShip(t),
      forgetCloseCheck: (id) => grad.forgetCloseCheck(id),
      emitWolf: (draft) => events.emit(draft),
      detach: (t) => registry.detach(t),
      effectiveModelView: (t, stored) => settings.effectiveModelView(t, stored),
      assertPickableModel: (pick) => settings.assertPickableModel(pick),
      focusView: (t) => focus.focusView(t),
      moveFocus: (t, b) => focus.moveFocus(t, b),
      clearFocus: (t) => focus.clearFocus(t),
    },
  };
}
