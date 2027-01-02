import { STARTING_LIMITS } from "./limits.js";
import { named, type Rule, type Run, within } from "./rule.js";

const LIMIT = STARTING_LIMITS["long block, ms"];

const longestTask = (run: Run) =>
  named(run, "console", "recorder.cost").length ? Math.max(0, ...named(run, "console", "long-task").map((r) => r.ms!)) : undefined;
const longestDelay = (src: "hub" | "wolf") => (run: Run) => {
  const delays = named(run, src, "loop.delay.max").map((r) => r.ms!);
  return delays.length ? Math.max(...delays) : undefined;
};

export const longBlock: Rule = {
  name: "no long block",
  judge: (runs) =>
    within([
      { label: "longest console long task ms", limit: LIMIT, values: runs.map(longestTask) },
      { label: "longest wolf loop delay ms", limit: LIMIT, values: runs.map(longestDelay("wolf")) },
      { label: "longest loop delay ms of the process hosting the hub", limit: LIMIT, values: runs.map(longestDelay("hub")) },
    ]),
};
