/** Non-owner messages waiting behind an open card: in-memory list mirrored to disk (held-store), drained in order. */
import { loadHeld, saveHeld, type HeldMessage } from "./held-store.js";

export interface HeldQueueDeps {
  den: string | undefined;
  threadId: string;
  /** Open cards holding messages back right now: the drain runs only at zero. */
  pendingCards: () => number;
  /** Deliver one held message; resolves once the engine accepted it. */
  deliver: (h: HeldMessage) => Promise<unknown>;
  onError: (e: unknown) => void;
}

export class HeldQueue {
  private items: HeldMessage[] = [];
  private seq = 0;
  private chain: Promise<void> = Promise.resolve();
  private closed = false;
  private retry: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly d: HeldQueueDeps) {}

  get length(): number {
    return this.items.length;
  }

  /** Load what a previous run left on disk. */
  load(): void {
    if (!this.d.den) return;
    this.items = loadHeld(this.d.den, this.d.threadId);
    this.seq = this.items.reduce((n, h) => Math.max(n, Number(h.id.replace("held-", "")) || 0), 0);
  }

  /** The held message with exactly this text, if any (delivery-marker dedupe). */
  findByText(text: string): HeldMessage | undefined {
    return this.items.find((h) => h.text === text);
  }

  /** Whether a held message contains `needle`. */
  holds(match: string | ((text: string) => boolean)): boolean {
    return this.items.some((h) => (typeof match === "string" ? h.text.includes(match) : match(h.text)));
  }

  /** Hold a message (on disk too). Throws when the disk write fails: not held-safe, the caller retries. */
  add(m: Omit<HeldMessage, "id">): string {
    const id = `held-${++this.seq}`;
    this.items.push({ id, ...m });
    try {
      this.save();
    } catch (e) {
      this.items.pop();
      throw e;
    }
    return id;
  }

  private save(): void {
    if (!this.d.den) return;
    saveHeld(this.d.den, this.d.threadId, this.items);
  }

  /**
   * Deliver the held messages, oldest first, once no card holds them back. A delivery that raises a new card stops the drain
   * and the rest stay held, in order; the next card-settled resumes it. Each is removed only after deliver() resolved
   * (at-least-once). A failed delivery keeps its entry at the front and retries after 2 s.
   */
  drain(): void {
    this.chain = this.chain.then(async () => {
      while (this.items.length > 0 && !this.closed && this.d.pendingCards() === 0) {
        const h = this.items[0]!;
        try {
          await this.d.deliver(h);
        } catch (e) {
          this.d.onError(e);
          if (!this.closed && !this.retry) {
            this.retry = setTimeout(() => {
              this.retry = undefined;
              this.drain();
            }, 2000);
            this.retry.unref?.();
          }
          return;
        }
        this.items.shift();
        try {
          this.save();
        } catch (e) {
          this.d.onError(e);
        }
      }
    });
  }

  /** Stop delivering from this instance; items stay on disk for the next load. */
  close(): void {
    this.closed = true;
    if (this.retry) clearTimeout(this.retry);
    if (this.items.length > 0)
      this.d.onError(new Error(`thread ${this.d.threadId} closed with ${this.items.length} held message(s); they are delivered when it loads again`));
  }
}
