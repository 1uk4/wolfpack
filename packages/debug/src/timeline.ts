import type { DebugRecord } from "./record.js";

interface Stage {
  stage: string;
  at: number;
  ms?: number;
  route?: string;
  overlaps?: string[];
  match?: "id" | "order";
}
export interface Timeline {
  msg: string;
  reply?: string;
  ended?: string;
  sharedWith: string[];
  unsure: string[];
  stages: Stage[];
}
export interface Turn {
  thread: string;
  turn: string;
  msgs: string[];
  waits: Stage[];
}

const SLACK = 5;
const ENDED = "sent.turn-end.";
const endOf = (r: DebugRecord) => r.t + (r.ms ?? 0);
const overlap = (a: DebugRecord, b: DebugRecord) => a.t < endOf(b) && b.t < endOf(a);
const round = (n: number) => Math.round(n * 10) / 10;
const nameOf = (r: DebugRecord) => r.tags!.stage!;

const stagesFrom =
  (start: number) =>
  (name: string, r: DebugRecord | undefined, more: Partial<Stage> = {}): Stage[] =>
    r ? [{ stage: name, at: round(r.t - start), ...(r.ms === undefined ? {} : { ms: round(r.ms) }), ...more }] : [];

function waitStages(waits: DebugRecord[], hubRequests: DebugRecord[], start: number): Stage[] {
  const stage = stagesFrom(start);
  return waits.flatMap((w) => {
    const route = w.trace ? hubRequests.find((r) => r.trace === w.trace)?.tags?.route : undefined;
    const overlaps = waits.filter((o) => o !== w && overlap(w, o)).map(nameOf);
    return stage(`wait.${nameOf(w)}`, w, { ...(route ? { route } : {}), overlaps });
  });
}

const parts = (records: DebugRecord[]) => ({
  wolf: records.filter((r) => r.src === "wolf").sort((a, b) => a.t - b.t),
  hubRequests: records.filter((r) => r.src === "hub" && r.name === "request"),
});

function unsureOf(wolf: DebugRecord[], thread: string, from: number, until: number, stopped: boolean): string[] {
  const within = wolf.filter((r) => r.t < until + SLACK && endOf(r) >= from - SLACK);
  const own = (name: string) => within.some((r) => r.name === name && r.ids?.thread === thread);
  return [
    ...(own("model.retry") ? ["retry"] : []),
    ...(own("model.compaction") ? ["compaction"] : []),
    ...(within.some((r) => r.name === "model.request" && r.ids?.thread !== thread) ? ["other-request"] : []),
    ...(stopped ? ["stop"] : []),
  ];
}

export function timelines(records: DebugRecord[]): Timeline[] {
  const { wolf, hubRequests } = parts(records);
  const shownOn = records.filter((r) => r.src === "console");
  const submitted = hubRequests.filter((r) => r.tags?.route === "/v1/threads/:id/submit" && r.ids?.msg).sort((a, b) => a.t - b.t);
  return submitted.map((hub) => {
    const msg = hub.ids!.msg!;
    const own = wolf.filter((r) => r.ids?.msg === msg);
    const turn = own.find((r) => r.name === "reply")?.tags?.stage;
    const placed = own.find((r) => r.name === "input.placed");
    const carried = own.find((r) => r.name === "input.model");
    const thread = carried?.ids?.thread;
    const requests = carried
      ? wolf.filter((r) => r.name === "model.request" && r.tags?.stage === turn && r.ids?.thread === thread && r.ids!.seq! >= carried.ids!.seq!)
      : [];
    const model = requests.find((r) => r.ids!.seq === carried!.ids!.seq);
    const firstText = wolf.find((r) => r.name === "model.first-text" && requests.some((q) => q.ids!.seq === r.ids?.seq));
    const next = firstText && requests.find((q) => q.ids!.seq! > firstText.ids!.seq!);
    const sent =
      firstText && wolf.find((r) => r.name === "sent.first-text" && r.ids?.thread === thread && r.t >= firstText.t - SLACK && r.t < (next?.t ?? Infinity));
    const sentAt = shownOn.find((r) => r.name === "request" && r.trace === hub.trace);
    const shown = sent && shownOn.find((r) => r.name === "event.text-delta" && r.ids?.thread === sent.ids!.thread && r.ids!.seq === sent.ids!.seq);
    const turnEnd = turn ? wolf.find((r) => r.name.startsWith(ENDED) && r.tags?.stage === turn) : undefined;
    const ended = turnEnd?.name.slice(ENDED.length);
    const start = (sentAt ?? hub).t;
    const stage = stagesFrom(start);
    const stopped = ended === "aborted" || own.some((r) => r.name === "input.resent");
    const until = sent?.t ?? turnEnd?.t ?? endOf(own.at(-1) ?? hub);
    const receive = own.find((r) => r.name === "submit");
    const resent = own.find((r) => r.name === "input.resent");
    const stages = [
      ...stage("console.submit", sentAt),
      ...stage("hub.submit", hub),
      ...stage("wolf.receive", receive),
      ...waitStages(
        own.filter((r) => r.name === "wait"),
        hubRequests,
        start,
      ),
      ...stage("wolf.input-resent", resent),
      ...stage("wolf.input-placed", placed),
      ...stage("wolf.model-request", model, { match: "id" }),
      ...(firstText ? [{ stage: "wolf.model-first-text", at: round(endOf(firstText) - start), match: "id" as const }] : []),
      ...stage("wolf.first-text-sent", sent, { match: "order" }),
      ...stage("console.first-text", shown, { match: "order" }),
    ].sort((a, b) => a.at - b.at);
    const sharedWith = turn ? [...new Set(wolf.filter((r) => r.name === "reply" && r.tags?.stage === turn && r.ids!.msg !== msg).map((r) => r.ids!.msg!))] : [];
    const unsure = placed ? unsureOf(wolf, placed.ids!.thread!, placed.t, until, stopped) : stopped ? ["stop"] : [];
    return { msg, ...(turn ? { reply: turn } : {}), ...(ended ? { ended } : {}), sharedWith, unsure, stages };
  });
}

export function turns(records: DebugRecord[]): Turn[] {
  const { wolf, hubRequests } = parts(records);
  const waits = wolf.filter((r) => r.name === "wait" && !r.ids?.msg && r.ids?.thread && r.ids.seq !== undefined);
  const grouped = new Map<string, DebugRecord[]>();
  for (const w of waits) {
    const key = `${w.ids!.thread} ${w.ids!.seq}`;
    grouped.set(key, [...(grouped.get(key) ?? []), w]);
  }
  return [...grouped.values()].map((own) => {
    const { thread, seq } = own[0]!.ids!;
    const turn = `turn-${seq}`;
    const msgs = wolf.filter((r) => r.name === "reply" && r.tags?.stage === turn && r.ids?.thread === thread).map((r) => r.ids!.msg!);
    const start = wolf.find((r) => r.name === "sent.turn-start" && r.tags?.stage === turn && r.ids?.thread === thread)?.t ?? own[0]!.t;
    return { thread: thread!, turn, msgs, waits: waitStages(own, hubRequests, start) };
  });
}
