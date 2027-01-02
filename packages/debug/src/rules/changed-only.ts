import { STARTING_LIMITS } from "./limits.js";
import { named, notProven, type Rule, spread, sum } from "./rule.js";

const SMALL = STARTING_LIMITS["unchanged answers are counted above, bytes"];

export const changedOnly: Rule = {
  name: "send only what changed",
  judge(runs) {
    if (!runs.every((run) => named(run, "hub", "request").some((r) => r.tags?.stage))) return notProven("the hub did not record request methods in every run");
    const same = runs.map((run) => named(run, "hub", "response.unchanged").filter((r) => r.bytes! > SMALL));
    const routes = [...new Set(same.flat().map((r) => r.tags?.route ?? "no route"))];
    const measured = [
      `answers over ${SMALL} bytes identical to the one before for the same URL and caller: ${spread(same.map((s) => s.length))}`,
      `bytes in them: ${spread(same.map((s) => sum(s.map((r) => r.bytes!))))}`,
      ...(routes.length ? [`routes: ${routes.join("; ")}`] : []),
    ];
    if (same.every((s) => s.length)) return { result: "fail", measured, why: "unchanged data was sent again, in every run" };
    return notProven("whether a changed answer repeats unchanged parts is not recorded, nor are stream bytes", measured);
  },
};
