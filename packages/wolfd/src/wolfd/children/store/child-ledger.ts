/** The per-child ledger: numbered entries appended to `ledgers/<id>.jsonl`. */
import type { LedgerEntry, LedgerKind, LedgerParty } from "@wolfpack/protocol";
import { appendLedger, readLedger } from "./subagent-store.js";

export class ChildLedger {
  private readonly seq = new Map<string, number>();

  constructor(
    private readonly den: string,
    private readonly onError: (e: unknown) => void,
  ) {}

  read(childId: string): LedgerEntry[] {
    return readLedger(this.den, childId, this.onError);
  }

  append(childId: string, from: LedgerParty, to: LedgerParty, kind: LedgerKind, text: string): void {
    const id = (this.seq.get(childId) ?? this.read(childId).length) + 1;
    this.seq.set(childId, id);
    try {
      appendLedger(this.den, childId, { id, at: new Date().toISOString(), from, to, kind, text });
    } catch (e) {
      this.onError(e);
    }
  }
}
