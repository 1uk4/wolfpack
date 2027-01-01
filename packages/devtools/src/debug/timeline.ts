import type { DebugRecord } from "@wolfpack/debug";

interface Stage {
  stage: string;
  at: number;
  ms?: number;
  route?: string;
  overlaps?: string[];
}
interface Timeline {
  msg: string;
  reply?: string;
  ended?: string;
  sharedWith: string[];
  stages: Stage[];
}

const SLACK = 5;
const ENDED = "sent.turn-end.";
const endOf = (r: DebugRecord) => r.t + (r.ms ?? 0);
const overlap = (a: DebugRecord, b: DebugRecord) => a.t < endOf(b) && b.t < endOf(a);
const round = (n: number) => Math.round(n * 10) / 10;
const nameOf = (r: DebugRecord) => r.tags!.stage!;

export function timelines(records: DebugRecord[]): Timeline[] {
  const wolf = records.filter((r) => r.src === "wolf").sort((a, b) => a.t - b.t);
  const shownOn = records.filter((r) => r.src === "console");
  const hubRequests = records.filter((r) => r.src === "hub" && r.name === "request");
  const submitted = hubRequests.filter((r) => r.tags?.route === "/v1/threads/:id/submit" && r.ids?.msg).sort((a, b) => a.t - b.t);
  return submitted.map((hub) => {
    const msg = hub.ids!.msg!;
    const own = wolf.filter((r) => r.ids?.msg === msg);
    const turn = own.find((r) => r.name === "reply")?.tags?.stage;
    const placed = own.find((r) => r.name === "input.placed");
    const inTurn = (name: string, after: number) => (turn ? wolf.find((r) => r.name === name && r.tags?.stage === turn && r.t >= after - SLACK) : undefined);
    const model = placed && inTurn("model.request", placed.t);
    const firstText = model && inTurn("model.first-text", model.t);
    const sent = model && inTurn("sent.first-text", model.t);
    const sentAt = shownOn.find((r) => r.name === "request" && r.trace === hub.trace);
    const shown = sent && shownOn.find((r) => r.name === "event.text-delta" && r.ids?.thread === sent.ids!.thread && r.ids!.seq === sent.ids!.seq);
    const turnEnd = turn ? wolf.find((r) => r.name.startsWith(ENDED) && r.tags?.stage === turn) : undefined;
    const until = turnEnd?.t ?? endOf(own.at(-1) ?? hub);
    const tools = placed ? wolf.filter((r) => r.name === "wait" && !r.ids?.msg && nameOf(r).startsWith("tool.") && r.t >= placed.t - SLACK && r.t < until) : [];
    const waits = [...own.filter((r) => r.name === "wait"), ...tools];
    const start = (sentAt ?? hub).t;
    const stage = (name: string, r: DebugRecord | undefined, more: Partial<Stage> = {}): Stage[] =>
      r ? [{ stage: name, at: round(r.t - start), ...(r.ms === undefined ? {} : { ms: round(r.ms) }), ...more }] : [];
    const routeOf = (w: DebugRecord) => {
      const route = w.trace ? hubRequests.find((r) => r.trace === w.trace)?.tags?.route : undefined;
      return route ? { route } : {};
    };
    const stages = [
      ...stage("console.submit", sentAt),
      ...stage("hub.submit", hub),
      ...stage(
        "wolf.receive",
        own.find((r) => r.name === "submit"),
      ),
      ...waits.flatMap((w) => stage(`wait.${nameOf(w)}`, w, { ...routeOf(w), overlaps: waits.filter((o) => o !== w && overlap(w, o)).map(nameOf) })),
      ...stage(
        "wolf.input-resent",
        own.find((r) => r.name === "input.resent"),
      ),
      ...stage("wolf.input-placed", placed),
      ...stage("wolf.model-request", model),
      ...(firstText ? [{ stage: "wolf.model-first-text", at: round(endOf(firstText) - start) }] : []),
      ...stage("wolf.first-text-sent", sent),
      ...stage("console.first-text", shown),
    ].sort((a, b) => a.at - b.at);
    const sharedWith = turn ? [...new Set(wolf.filter((r) => r.name === "reply" && r.tags?.stage === turn && r.ids!.msg !== msg).map((r) => r.ids!.msg!))] : [];
    return { msg, ...(turn ? { reply: turn } : {}), ...(turnEnd ? { ended: turnEnd.name.slice(ENDED.length) } : {}), sharedWith, stages };
  });
}
