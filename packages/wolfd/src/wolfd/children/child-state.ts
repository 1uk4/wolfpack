/** ChildSet: the child records of one wolf, owned by the thread registry, persisted through the child store (one write for state and outbox). */
import type { EngineConversation } from "@wolfpack/engine/turn";
import type { ChildStore } from "./store/child-store.js";
import { byName, positionOf } from "./store/child-records.js";
import type { ChildRecord } from "./store/subagent-store.js";

const TOKENS_WRITE_MS = 3_000;

export class ChildSet {
  /** The records (the manager reassigns it when it removes one). */
  records: ChildRecord[];
  /**
   * Settled children with no thread yet (attached on first use): their conversation, and whether clients were told
   * they are closed. Their bash lockdown and fence are already in place.
   */
  readonly dormant = new Map<string, { conv: EngineConversation; closed: boolean }>();

  constructor(
    private readonly store: ChildStore,
    private readonly onError: (e: unknown) => void,
  ) {
    this.records = store.load(onError);
  }

  get(id: string): ChildRecord | undefined {
    return this.records.find((r) => r.id === id);
  }
  has(id: string): boolean {
    return this.records.some((r) => r.id === id);
  }
  byParent(parentId: string): ChildRecord[] {
    return this.records.filter((r) => r.parentThreadId === parentId);
  }
  byName(parentId: string, name: string): ChildRecord | undefined {
    return byName(this.records, parentId, name);
  }
  positionOf(r: ChildRecord): number {
    return positionOf(this.records, r);
  }
  add(rec: ChildRecord): void {
    this.records.push(rec);
  }
  remove(rec: ChildRecord): void {
    this.records = this.records.filter((r) => r !== rec);
  }
  private tokenWrite: NodeJS.Timeout | undefined;
  private closed = false;
  private unsaved = false;
  /** Write every record now; a failed write is reported, not thrown. */
  persist(): void {
    clearTimeout(this.tokenWrite);
    this.tokenWrite = undefined;
    this.unsaved = true;
    try {
      this.store.save(this.records);
      this.unsaved = false;
    } catch (e) {
      this.onError(e);
    }
  }
  /** For token counts only: a maximum wait, not a debounce. */
  persistSoon(): void {
    if (this.closed) return;
    this.unsaved = true;
    this.tokenWrite ??= setTimeout(() => this.persist(), TOKENS_WRITE_MS).unref();
  }
  flush(): void {
    if (this.unsaved) this.persist();
  }
  close(): void {
    this.flush();
    this.closed = true;
  }
}
