import type { DebugRecord } from "../record.js";
import { STARTING_LIMITS } from "./limits.js";
import { named, notProven, type Rule, type Run, spread, sum } from "./rule.js";

const LIMIT = STARTING_LIMITS["wait under no name, ms"];
const endOf = (r: DebugRecord) => r.t + (r.ms ?? 0);

function covered(spans: DebugRecord[], from: number, until: number): number {
  let at = from;
  let total = 0;
  for (const s of [...spans].sort((a, b) => a.t - b.t)) {
    const start = Math.max(at, s.t);
    const end = Math.min(until, endOf(s));
    if (end <= start) continue;
    total += end - start;
    at = end;
  }
  return total;
}

function measure(run: Run): { unnamed: number; inTurn: number; byName: Map<string, number> } | undefined {
  const waits = named(run, "wolf", "wait");
  const byName = new Map<string, number>();
  let unnamed: number | undefined;
  for (const submit of named(run, "wolf", "submit")) {
    const carried = named(run, "wolf", "input.model").find((r) => r.ids?.msg === submit.ids?.msg);
    const request = carried && named(run, "wolf", "model.request").find((r) => r.ids?.thread === carried.ids?.thread && r.ids?.seq === carried.ids?.seq);
    if (!request) continue;
    const own = waits.filter((w) => w.ids?.thread === request.ids!.thread && (!w.ids!.msg || w.ids!.msg === submit.ids!.msg));
    unnamed = Math.max(unnamed ?? 0, request.t - submit.t - covered(own, submit.t, request.t));
  }
  if (unnamed === undefined) return undefined;
  for (const w of waits) byName.set(w.tags!.stage!, (byName.get(w.tags!.stage!) ?? 0) + w.ms!);
  const turn = waits.filter((w) => !w.ids?.msg);
  const span = covered(turn, 0, Number.MAX_SAFE_INTEGER);
  return { unnamed, inTurn: sum(turn.map((w) => w.ms!)) - span, byName };
}

export const waits: Rule = {
  name: "waits are named, needed, and overlap when they can",
  judge(runs) {
    const found = runs.map(measure);
    if (found.some((f) => !f)) return notProven("no send with its wolf receive and first model request in every run");
    const all = found.map((f) => f!);
    const names = [...new Set(all.flatMap((f) => [...f.byName.keys()]))].sort();
    const measured = [
      `longest time from receive to model request under no named wait, ms: ${spread(all.map((f) => f.unnamed))} (limit ${LIMIT})`,
      ...names.map((name) => `wait ${name}, total ms: ${spread(all.map((f) => f.byName.get(name) ?? 0))}`),
      `ms of turn waits that overlapped another: ${spread(all.map((f) => f.inTurn))}`,
    ];
    if (all.every((f) => f.unnamed > LIMIT)) return { result: "fail", measured, why: "time without a named wait over the limit, in every run" };
    return notProven("whether each wait was needed, and could have overlapped, is not recorded", measured);
  },
};
