import type { DebugRecord } from "../record.js";
import { STARTING_LIMITS } from "./limits.js";
import { named, notProven, recorded, type Rule, type Run, sum, within } from "./rule.js";

const LIMITS = {
  requests: STARTING_LIMITS["idle: console requests per second"],
  cpu: STARTING_LIMITS["idle: wolf CPU ms per second"],
  events: STARTING_LIMITS["idle: events applied per second"],
  tasks: STARTING_LIMITS["idle: console long tasks"],
  models: STARTING_LIMITS["idle: model requests"],
};

function asked(run: Run, window: string): string[] {
  const mark = run.records.find((r) => r.name === `window.${window}`)!;
  const inside = named(run, "console", "request").filter((r) => r.t >= mark.t && r.t <= mark.t + mark.ms!);
  return inside.flatMap((r) => (r.tags?.route ? [r.tags.route] : []));
}

function during(run: Run, window: string) {
  const mark = run.records.find((r) => r.name === `window.${window}`);
  if (!mark?.ms) return undefined;
  const inside = (r: DebugRecord) => r.t >= mark.t && r.t <= mark.t + mark.ms!;
  const count = (src: DebugRecord["src"], match: (name: string) => boolean) => run.records.filter((r) => r.src === src && match(r.name) && inside(r)).length;
  const cpu = named(run, "wolf", "cpu").filter((r) => inside(r) && r.t - 1000 >= mark.t);
  const seconds = mark.ms / 1000;
  const seen = recorded(run, "console", "recorder.cost", mark.t, mark.t + mark.ms);
  const wolf = recorded(run, "wolf", "cpu", mark.t, mark.t + mark.ms);
  return {
    requests: seen ? count("console", (n) => n === "request") / seconds : undefined,
    events: seen ? count("console", (n) => n.startsWith("event.")) / seconds : undefined,
    tasks: seen ? count("console", (n) => n === "long-task") : undefined,
    models: wolf && cpu.length ? count("wolf", (n) => n === "model.request") : undefined,
    cpu: wolf && cpu.length ? sum(cpu.map((r) => r.ms!)) / cpu.length : undefined,
  };
}

const LABELS = {
  requests: "console requests per s",
  events: "events applied per s",
  tasks: "console long tasks",
  models: "model requests",
  cpu: "wolf CPU ms per s",
};

export const idle: Rule = {
  name: "idle and unseen cost about nothing",
  judge(runs) {
    const windows = ["idle", "unseen"];
    const found = windows.map((w) => runs.map((run) => during(run, w)));
    const absent = windows.filter((_, i) => found[i]!.some((f) => !f));
    if (absent.length) return notProven(`no ${absent.join(" or ")} window was recorded in every run`);
    const judged = within(
      windows.flatMap((w, i) =>
        (Object.keys(LABELS) as (keyof typeof LABELS)[]).map((key) => ({
          label: `${w}: ${LABELS[key]}`,
          limit: LIMITS[key],
          values: found[i]!.map((f) => f![key]),
        })),
      ),
    );
    const routes = [...new Set(runs.flatMap((run) => windows.flatMap((w) => asked(run, w))))].sort();
    if (!routes.length) return judged;
    return { ...judged, measured: [...judged.measured, `requests in the idle and unseen windows went to: ${routes.join("; ")}`] };
  },
};
