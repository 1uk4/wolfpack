// Pure: the rows of the thread header's details. Money of different billing kinds is never added or compared. No I/O, no React.
import type { CostSums, ThreadCostSplit } from "@wolfpack/protocol";
import { costParts } from "../../../../shared/cost";
import type { FeatureModel } from "../feature-progress";
import { money } from "./thread-stats";

/** One line per billing kind with a value; otherwise the one figure ("not counted", "local · free", "—"). */
export function moneyLines(s: CostSums): string[] {
  const kinds = [s.apiUsd, s.notionalUsd, s.otherUsd].filter((v) => v > 0);
  return kinds.length > 1 ? costParts(s) : [money(s).text];
}

export type BillingKind = "apiUsd" | "notionalUsd" | "otherUsd";

export function barKind(total: CostSums): BillingKind | null {
  const kinds = (["apiUsd", "notionalUsd", "otherUsd"] as const).filter((k) => total[k] > 0);
  return kinds.length === 1 ? kinds[0]! : null;
}

export const tokensIn = (s: { input: number; cacheRead: number; cacheWrite: number }): number => s.input + s.cacheRead + s.cacheWrite;

const NO_SUMS: CostSums = { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, apiUsd: 0, notionalUsd: 0, otherUsd: 0, unpriced: 0 };

export function addSums(list: readonly CostSums[]): CostSums {
  const out = { ...NO_SUMS };
  for (const s of list) for (const k of Object.keys(out) as (keyof CostSums)[]) out[k] += s[k];
  return out;
}

export const agentLabel = (agent: string): string => agent.charAt(0).toUpperCase() + agent.slice(1);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function shortDate(iso: string): string {
  return `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;
}

export function dayRows(split: ThreadCostSplit): { day: string; label: string; sums: CostSums }[] {
  return [...split.byDay].reverse().map((d) => ({ ...d, label: d.day === split.today ? "Today" : String(Number(d.day.slice(8, 10))) }));
}

export interface TaskRow {
  id: string;
  label: string;
  sums: CostSums;
}

export function taskRows(split: ThreadCostSplit, tasks: FeatureModel | null): TaskRow[] {
  const cost = new Map(split.byTask.map((t) => [t.taskId, t.sums]));
  const rows = (tasks?.graph.nodes ?? []).map((n) => ({ id: n.id, label: n.label, sums: cost.get(n.id) ?? NO_SUMS }));
  const listed = new Set(rows.map((r) => r.id));
  for (const t of split.byTask) if (t.taskId !== null && !listed.has(t.taskId)) rows.push({ id: t.taskId, label: t.taskId, sums: t.sums });
  const between = cost.get(null);
  if (between) rows.push({ id: "between", label: "Between tasks", sums: between });
  return rows;
}

export function costliest(rows: readonly TaskRow[], kind: BillingKind | null, limit: number): { shown: TaskRow[]; hidden: TaskRow[] } {
  const size = (r: TaskRow): number => (kind ? r.sums[kind] : tokensIn(r.sums) + r.sums.output);
  const top = new Set([...rows].sort((a, b) => size(b) - size(a)).slice(0, limit));
  return { shown: rows.filter((r) => top.has(r)), hidden: rows.filter((r) => !top.has(r)) };
}
