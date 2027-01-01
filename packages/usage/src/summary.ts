/**
 * Daily summaries of the ledger (docs/architecture/usage.md section 7): ledger events grouped into the rows
 * `POST /v1/usage` carries and `GET /v1/usage` returns. One pure summariser serves hubd (an all-local hub reading the
 * ledger) and the machine poster (workerd), so the two cannot disagree. Content-free: no session, thread or provider.
 */
import { ENGINE_STEP_TO_STEP, STEPS, type Step, type UsageEvent } from "./usage-log.js";

export interface SummaryMeasures {
  calls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  apiUsd: number;
  notionalUsd: number;
  otherUsd: number;
  unpriced: number;
}

/** One group of one machine's day. Shape-compatible with protocol's UsageSummaryRow. */
export interface SummaryRow extends SummaryMeasures {
  day: string;
  machine: string;
  wolf: string;
  workspace?: string;
  step: Step;
  item?: string;
  model?: string;
}

const zero = (): SummaryMeasures => ({ calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, apiUsd: 0, notionalUsd: 0, otherUsd: 0, unpriced: 0 });

/** A stored "other" is re-read from `use`: older engines stored it for memory steps, older rows have no step. */
function stepOf(e: UsageEvent): Step {
  if (e.step && e.step !== "other") return e.step;
  if (e.use === "main") return "chat";
  if (e.use === "subagent" || e.use.startsWith("subagent:")) return "subagent";
  const named = e.use.startsWith("step:") ? e.use.slice(5) : "";
  if ((STEPS as readonly string[]).includes(named)) return named as Step;
  return Object.hasOwn(ENGINE_STEP_TO_STEP, named) ? ENGINE_STEP_TO_STEP[named as keyof typeof ENGINE_STEP_TO_STEP] : "other";
}

/** Group ledger events into summary rows by UTC day. Events with no `machine` stamp count as `localMachine`. */
export function summarizeEvents(events: UsageEvent[], localMachine: string): SummaryRow[] {
  const groups = new Map<string, SummaryRow>();
  for (const e of events) {
    const d = new Date(e.ts);
    if (Number.isNaN(d.getTime())) continue;
    const key = {
      day: d.toISOString().slice(0, 10),
      machine: e.machine || localMachine,
      wolf: e.wolf,
      ...(e.workspace ? { workspace: e.workspace } : {}),
      step: stepOf(e),
      ...(e.item ? { item: e.item } : {}),
      ...(e.model ? { model: e.model } : {}),
    };
    const k = [key.day, key.machine, key.wolf, key.workspace ?? "", key.step, key.item ?? "", key.model ?? ""].join("\u0001");
    let row = groups.get(k);
    if (!row) groups.set(k, (row = { ...key, ...zero() }));
    row.calls++;
    row.input += e.input;
    row.output += e.output;
    row.cacheRead += e.cacheRead;
    row.cacheWrite += e.cacheWrite;
    if (e.costUsd === undefined || e.costSource === "unknown") row.unpriced++;
    else if (e.billing === "api") row.apiUsd += e.costUsd;
    else if (e.billing === "subscription") row.notionalUsd += e.costUsd;
    else row.otherUsd += e.costUsd;
  }
  return [...groups.values()];
}

/** One machine's ledger as POST /v1/usage bodies' rows, by UTC day: this machine's events (stamped with it, or unstamped), all wolves. */
export function summarizeMachineDays(events: UsageEvent[], machine: string): Map<string, Omit<SummaryRow, "day" | "machine">[]> {
  const out = new Map<string, Omit<SummaryRow, "day" | "machine">[]>();
  for (const { day, machine: _m, ...row } of summarizeEvents(events, machine)) {
    if (_m !== machine) continue;
    const rows = out.get(day) ?? [];
    rows.push(row);
    out.set(day, rows);
  }
  return out;
}
