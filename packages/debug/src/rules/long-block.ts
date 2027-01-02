import { STARTING_LIMITS } from "./limits.js";
import { named, notProven, recorded, type Rule, type Run, within } from "./rule.js";

const LIMIT = STARTING_LIMITS["long block, ms"];

const longestTask = (run: Run) =>
  named(run, "console", "recorder.cost").length ? Math.max(0, ...named(run, "console", "long-task").map((r) => r.ms!)) : undefined;
const longestDelay = (src: "hub" | "wolf") => (run: Run) => {
  const delays = named(run, src, "loop.delay.max").map((r) => r.ms!);
  return delays.length ? Math.max(...delays) : undefined;
};

function stopped(run: Run): string[] {
  const from = Math.min(...run.records.map((r) => r.t));
  const until = Math.max(...run.records.map((r) => r.t + (r.name.startsWith("window.") ? r.ms! : 0)));
  const work = run.records.filter((r) => r.name.startsWith("window.") || (r.src === "wolf" && r.name === "submit"));
  const loaded = Math.min(...(work.length ? work : named(run, "console", "recorder.cost")).map((r) => r.t));
  return [
    ...(recorded(run, "console", "recorder.cost", loaded, until) ? [] : ["console"]),
    ...(["wolf", "hub"] as const).filter((src) => !recorded(run, src, "loop.delay.max", from, until)),
  ];
}

export const longBlock: Rule = {
  name: "no long block",
  judge(runs) {
    const found = within([
      { label: "longest console long task ms", limit: LIMIT, values: runs.map(longestTask) },
      { label: "longest wolf loop delay ms", limit: LIMIT, values: runs.map(longestDelay("wolf")) },
      { label: "longest loop delay ms of the process hosting the hub", limit: LIMIT, values: runs.map(longestDelay("hub")) },
    ]);
    const silent = [...new Set(runs.flatMap(stopped))];
    if (found.result !== "pass" || !silent.length) return found;
    return notProven(`stopped recording partway in a run: ${silent.join(", ")}`, found.measured);
  },
};
