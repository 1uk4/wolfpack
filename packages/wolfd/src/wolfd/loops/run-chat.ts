import { DEFAULT_THREAD_SETTINGS, resolveThreadSettings, type ThreadSettings } from "@wolfpack/protocol";
import type { ThreadHost } from "../threads/thread-host.js";
import type { ThreadRuntime } from "../threads/thread.js";
import { recordOwnerReply, touchOwnerReply } from "../threads/threads.js";

const RUN_OVER_NOTE =
  "(System note: the scheduled run is over. The owner is here and replying to you. Ask him as you normally would, and do not end with a SUMMARY: or NEEDS-YOU: line.)\n\n";

export class RunChat {
  arriving = 0;
  private sending = 0;
  private undo?: () => void;
  private unsent: string[] = [];

  constructor(
    private readonly t: ThreadRuntime,
    private readonly host: ThreadHost,
    private readonly retire: () => Promise<string[]>,
    private readonly say: (message: string) => void,
  ) {}

  async drop(): Promise<void> {
    this.unsent.push(...(await this.retire()));
  }

  sayNotSent(): void {
    const lost = this.unsent.splice(0).join("\n\n");
    if (lost) this.say(`Not sent, because the loop run ended: ${JSON.stringify(lost)}`);
  }

  private get unopened(): boolean {
    return this.t.runOver && !this.t.ownerRepliedAt;
  }

  preface(): string {
    return this.unopened ? RUN_OVER_NOTE : "";
  }

  async arrive<T>(deliver: () => Promise<T>): Promise<T> {
    this.arriving++;
    try {
      return await deliver();
    } finally {
      this.arriving--;
    }
  }

  async send<T>(submit: () => Promise<T>): Promise<T> {
    if (this.unopened) {
      await this.drop();
      if (this.unopened) this.undo = this.open();
    }
    this.sending++;
    try {
      const r = await submit();
      this.undo = undefined;
      this.touch();
      return r;
    } catch (e) {
      if (this.sending === 1) this.undo?.();
      throw e;
    } finally {
      this.sending--;
    }
  }

  async keepLate(r: { messageId: string; disposition: string }, typed: readonly string[], takeBack: (id: number) => Promise<string>): Promise<boolean> {
    if (!this.unopened) return true;
    if (r.disposition !== "started" && (await takeBack(Number(r.messageId))) !== "taken") {
      this.unsent.push(...typed);
      this.sayNotSent();
      return false;
    }
    await this.drop();
    this.open();
    return true;
  }

  private touch(): void {
    const { t, host } = this;
    if (!t.ownerRepliedAt) return;
    t.ownerRepliedAt = new Date().toISOString();
    try {
      if (host.den) touchOwnerReply(host.den, t.summary.id, t.ownerRepliedAt, (e) => host.onError(e));
    } catch (e) {
      host.onError(e);
    }
  }

  private open(): () => void {
    const { t, host } = this;
    const before = t.settings;
    const record = (at: string | undefined, settings: ThreadSettings) => {
      if (host.den) recordOwnerReply(host.den, t.summary.id, Number(t.conv.id), at, settings, (e) => host.onError(e));
      t.ownerRepliedAt = at;
      t.settings = settings;
      host.emitWolf({ type: "thread-updated", thread: t.threadSummary() });
    };
    const autonomy = before.autonomy === "hands-off" ? DEFAULT_THREAD_SETTINGS.autonomy : before.autonomy;
    record(new Date().toISOString(), resolveThreadSettings({ ...before, autonomy }));
    return () => record(undefined, before);
  }
}
