import { named, notProven, type Rule, spread } from "./rule.js";

export const view: Rule = {
  name: "after any fault the view equals the record",
  judge(runs) {
    if (!runs.every((run) => run.header.conditions.some((c) => c.startsWith("fault-")))) return notProven("no fault was applied");
    const compares = runs.map((run) => named(run, "console", "view.compare"));
    if (compares.some((c) => !c.length)) return notProven("the view was not compared with the record in every run");
    const differs = compares.map((c) => c.filter((r) => r.tags?.stage !== "same").length);
    const measured = [`comparisons that differed: ${spread(differs)}`];
    return differs.some(Boolean) ? { result: "fail", measured, why: "the view differed from the record" } : { result: "pass", measured };
  },
};
