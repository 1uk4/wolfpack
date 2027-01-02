import { STARTING_LIMITS } from "./limits.js";
import { named, notProven, type Rule, type Run, spread } from "./rule.js";

const TAIL = STARTING_LIMITS["one action: ms counted after its turn ends"];
const NAMED = /^(\/v1\/threads\/:id)?[^:]*$/;

const isStream = (route: string) => route === "/v1/events" || route.endsWith("/stream");

function repeats(run: Run): { actions: number; worst: number; routes: Map<string, number>; unjoined: boolean } {
  const methods = new Map(named(run, "hub", "request").flatMap((r) => (r.trace ? [[r.trace, r.tags?.stage] as const] : [])));
  const joined = (r: { trace?: string }) => r.trace !== undefined && methods.has(r.trace);
  let unjoined = false;
  const seen = named(run, "console", "request");
  const sends = seen.filter((r) => r.tags?.route === "/v1/threads/:id/submit");
  const routes = new Map<string, number>();
  let actions = 0;
  let worst = 0;
  for (const send of sends) {
    const end = run.records.find((r) => r.src === "wolf" && r.name.startsWith("sent.turn-end.") && r.ids?.thread === send.ids?.thread && r.t > send.t);
    if (!end || sends.some((o) => o !== send && o.t > send.t && o.t <= end.t + TAIL)) continue;
    actions++;
    unjoined ||= !joined(send);
    const counts = new Map<string, number>();
    for (const r of seen) {
      const route = r.tags?.route;
      if (!route || !NAMED.test(route) || isStream(route) || r.t < send.t || r.t > end.t + TAIL) continue;
      if (!joined(r)) unjoined = true;
      if (!r.trace || methods.get(r.trace) !== "GET") continue;
      const key = `${route}${r.ids?.thread ? ` of ${r.ids.thread}` : ""}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const [key, n] of counts) {
      worst = Math.max(worst, n);
      if (n > 1) routes.set(key, Math.max(n, routes.get(key) ?? 0));
    }
  }
  return { actions, worst, routes, unjoined };
}

export const oneRead: Rule = {
  name: "one action, one read",
  judge(runs) {
    if (!runs.every((run) => named(run, "hub", "request").some((r) => r.tags?.stage))) return notProven("the hub did not record request methods in every run");
    const found = runs.map(repeats);
    if (found.some((f) => !f.actions)) return notProven("no send with a recorded end of turn and no other send in between, in every run");
    const routes = [...new Set(found.flatMap((f) => [...f.routes.keys()]))];
    const measured = [
      `most reads of one thing between a send and ${TAIL / 1000} s after its turn ended: ${spread(found.map((f) => f.worst))}`,
      ...routes.map((key) => `reads of ${key}: ${spread(found.map((f) => f.routes.get(key) ?? 1))}`),
      "only sends count as actions; routes naming something other than a thread are left out",
    ];
    const over = found.filter((f) => f.worst > 1).length;
    if (over === found.length) return { result: "fail", measured, why: "the same thing was read more than once after one send, in every run" };
    if (over) return notProven("repeated reads in some runs only", measured);
    if (found.some((f) => f.unjoined)) return notProven("a send, or a request after one, has no hub record, so what was read is not known", measured);
    return { result: "pass", measured };
  },
};
