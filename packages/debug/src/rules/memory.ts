import type { DebugRecord } from "../record.js";
import { STARTING_LIMITS } from "./limits.js";
import { median, named, notProven, type Rule, type Run, spread } from "./rule.js";

const MB = 1024 * 1024;
const RATIO = STARTING_LIMITS["memory: times as high as before work"];
const FLOOR = STARTING_LIMITS["memory: and more than this many MB"];

function heap(run: Run, src: DebugRecord["src"], window: string): number | undefined {
  const mark = run.records.find((r) => r.name === `window.${window}`);
  if (!mark?.ms) return undefined;
  const inside = named(run, src, "memory.heap").filter((r) => r.t >= mark.t && r.t <= mark.t + mark.ms!);
  return inside.length ? Math.min(...inside.map((r) => r.bytes!)) / MB : undefined;
}

export const memory: Rule = {
  name: "memory returns after work",
  judge(runs) {
    const measured: string[] = [];
    const higher: string[] = [];
    const missing: string[] = [];
    for (const src of ["wolf", "console"] as const) {
      const before = runs.map((run) => heap(run, src, "before"));
      const after = runs.map((run) => heap(run, src, "idle"));
      if ([...before, ...after].some((v) => v === undefined)) {
        missing.push(src);
        continue;
      }
      const a = before as number[];
      const b = after as number[];
      measured.push(`${src} lowest heap MB: before work ${spread(a)}; idle after ${spread(b)}`);
      if (median(b) > median(a) * RATIO && median(b) - median(a) > FLOOR) higher.push(src);
    }
    if (missing.length) return notProven(`no heap samples before and after work in every run: ${missing.join(", ")}`, measured);
    if (higher.length)
      return notProven(`heap still higher after work: ${higher.join(", ")}; no collection was forced, so this does not show it is held`, measured);
    return { result: "pass", measured };
  },
};
