import type { HelperAckBody } from "@wolfpack/protocol/helper-link";
import type { HelperRefusalCode } from "@wolfpack/protocol";
import { boundTo, type State, statementOf } from "./state.js";
import type { Config } from "./config.js";

export type Outcome = NonNullable<State["outcomes"]>[number];
const MAX = 256;
const SKEW = 60_000;

export function record(state: State, entry: Omit<Outcome, "sent">): State {
  const others = (state.outcomes ?? []).filter((o) => o.changeId !== entry.changeId);
  return { ...state, outcomes: [...others, { ...entry, sent: false }] };
}

export function closeDropped(config: Config, before: State, after: State, code: HelperRefusalCode, now: number): State {
  const still = new Set(after.waiting.map((w) => statementOf(w).changeId));
  const answered = new Set((after.outcomes ?? []).filter((o) => o.outcome !== "waiting").map((o) => o.changeId));
  let next = after;
  for (const { changeId, expiresAt } of before.waiting.map(statementOf)) {
    if (still.has(changeId) || answered.has(changeId)) continue;
    const why = expiresAt <= now ? "expired" : before.boundTo !== boundTo(config) ? "computer-changed" : code;
    next = record(next, { changeId, outcome: "refused", code: why, expiresAt });
  }
  return next;
}

const open = (o: Outcome) => !o.sent || o.outcome === "waiting";

export const full = (state: State) => (state.outcomes ?? []).filter(open).length >= MAX;

export function prune(state: State, now: number): State {
  if (!state.outcomes) return state;
  const kept = state.outcomes.filter((o) => open(o) || o.expiresAt + SKEW > now);
  let excess = kept.length - MAX;
  return { ...state, outcomes: excess > 0 ? kept.filter((o) => !(!open(o) && excess-- > 0)) : kept };
}

export const ackOf = ({ changeId, outcome, code }: Omit<Outcome, "sent" | "expiresAt">, version: number): HelperAckBody =>
  outcome === "refused" ? { changeId, version, outcome, code: code ?? "internal" } : { changeId, version, outcome };
