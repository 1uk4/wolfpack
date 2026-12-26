/** What a child thread reads of itself: its stored state and summary, its ledger and its token use. Held as ThreadRuntime.child. */
import type { AnyThreadSummary, LedgerEntry, LedgerKind, LedgerParty } from "@wolfpack/protocol";
import { closedOf, summaryOf, type SummaryEnv } from "../children/child-summary.js";
import type { ChildLedger } from "../children/store/child-ledger.js";
import type { ChildRecord } from "../children/store/subagent-store.js";

export class ThreadChild {
  constructor(
    private readonly id: string,
    private readonly env: SummaryEnv,
    private readonly ledger: ChildLedger | undefined,
    private readonly usage: (id: string, tokens: number) => void,
  ) {}

  state(): ChildRecord | undefined {
    return this.env.set.get(this.id);
  }
  summary(): AnyThreadSummary | undefined {
    const r = this.state();
    return r ? summaryOf(this.env, r) : undefined;
  }
  closed(): { closed: true; closedReason: string } | undefined {
    const r = this.state();
    const c = r ? closedOf(this.env, r) : undefined;
    return c && "closed" in c ? (c as { closed: true; closedReason: string }) : undefined;
  }
  appendLedger(from: LedgerParty, to: LedgerParty, kind: LedgerKind, text: string): void {
    this.ledger?.append(this.id, from, to, kind, text);
  }
  readLedger(): LedgerEntry[] | undefined {
    return this.ledger?.read(this.id);
  }
  recordUsage(tokens: number): void {
    if (tokens > 0) this.usage(this.id, tokens);
  }
}
