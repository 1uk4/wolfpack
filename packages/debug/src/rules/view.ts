import { named, notProven, type Rule } from "./rule.js";

const NEVER = "tool rows, cards, attachments and reasoning: not proven, not compared";

export const view: Rule = {
  name: "after any fault the view equals the record",
  judge(runs) {
    if (!runs.every((run) => run.header.conditions.some((c) => c.startsWith("fault-")))) return notProven("no fault was applied");
    const compares = runs.map((run) => named(run, "console", "view.compare"));
    if (compares.some((c) => !c.length)) return notProven("the view was not compared with the record in every run");
    const parts = [...new Set(compares.flat().map((r) => r.ids?.item ?? "view"))];
    let compared = 0;
    let differed = 0;
    const measured = parts.map((part) => {
      const stages = compares.map((c) => c.find((r) => (r.ids?.item ?? "view") === part)?.tags?.stage);
      const held = stages.filter((s) => s === "same" || s === "differs");
      const differs = held.filter((s) => s === "differs").length;
      compared += held.length;
      differed += differs;
      if (!differs && held.length < runs.length) return `${part}: not proven, the record held nothing to compare`;
      return `${part}: differed in ${differs} of ${runs.length} runs`;
    });
    measured.push(NEVER);
    if (differed) return { result: "fail", measured, why: "the view differed from the record" };
    return compared ? { result: "pass", measured } : notProven("no part of the record held anything to compare", measured);
  },
};
