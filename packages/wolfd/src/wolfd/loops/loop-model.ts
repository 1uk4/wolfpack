/**
 * Which model a loop run uses (work-wolfpack-ik0WhkH): the loop's pick, stored on the run thread like any thread's pick, else the
 * wolf's default. `ran` is what the hub is told; it is also kept on the thread row, for the report after a wolfd restart.
 */
import type { ThreadRuntime } from "../threads/thread.js";
import { loadThreads, saveThread, saveThreadModel, type SavedThread, type ThreadModelRef } from "../threads/threads.js";

export type EffectiveModel = (t: ThreadRuntime, stored: ThreadModelRef | null) => { effective?: ThreadModelRef; fallback?: boolean };

export interface RunModelDeps {
  den: string;
  threadId: string;
  thread: ThreadRuntime;
  pick: ThreadModelRef | undefined;
  /** Absent, or a wolf that cannot switch models: a pick cannot be used. */
  effective: EffectiveModel | undefined;
  canSwitch: boolean;
  onError(e: unknown): void;
}

const same = (a: ThreadModelRef, b: ThreadModelRef): boolean => a.provider === b.provider && a.id === b.id;

export class RunModel {
  ran: NonNullable<SavedThread["ran"]> = {};
  /** The run is on a pick that is not the default: a failed turn may be sent again. */
  onPick = false;

  constructor(private readonly d: RunModelDeps) {}

  private get byDefault(): ThreadModelRef | undefined {
    return this.d.effective?.(this.d.thread, null).effective;
  }

  /** Before the first prompt: saving the pick is not enough, the attached conversation needs a refresh to use it. */
  async apply(): Promise<void> {
    const { pick, thread } = this.d;
    if (!pick) {
      const model = this.byDefault;
      return this.record(model ? { model } : {});
    }
    const view = this.d.effective?.(thread, pick);
    if (!this.d.canSwitch) return this.useDefault(pick);
    this.store(pick);
    try {
      await thread.refreshModel();
    } catch (e) {
      this.d.onError(e);
      this.store(null); // the refused configure left the default in place
      return this.useDefault(pick);
    }
    if (view?.fallback) return this.useDefault(pick);
    const model = view?.effective ?? pick;
    const fallbackTo = this.byDefault;
    this.onPick = !fallbackTo || !same(model, fallbackTo);
    this.record({ model });
  }

  /** Put the thread back on the default. Throws when the engine refuses: the run then stays reported as on the pick. */
  async fallBack(): Promise<void> {
    const { pick, thread } = this.d;
    this.onPick = false;
    this.store(null);
    await thread.refreshModel();
    this.useDefault(pick!);
  }

  private useDefault(pick: ThreadModelRef): void {
    const model = this.byDefault;
    this.record({ ...(model ? { model } : {}), fallbackFrom: pick });
  }

  private store(model: ThreadModelRef | null): void {
    if (!saveThreadModel(this.d.den, this.d.threadId, false, model, this.d.onError)) throw new Error("the run thread is not saved");
  }

  private record(ran: RunModel["ran"]): void {
    this.ran = ran;
    const row = loadThreads(this.d.den, this.d.onError).find((t) => t.id === this.d.threadId);
    if (row) saveThread(this.d.den, { ...row, ran }, this.d.onError);
  }
}

/** Whether the run has done anything the owner could see or that had an effect: reply text or a tool call. */
export const hasActed = (t: ThreadRuntime): boolean =>
  t.detail().messages.some((m) => m.role === "assistant" && (m.text.trim() !== "" || (m.tools?.length ?? 0) > 0));
