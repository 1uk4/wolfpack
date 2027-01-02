import { AsyncLocalStorage } from "node:async_hooks";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Fact, Probe } from "../probe.js";
import { quietly } from "../quietly.js";

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:~/-]{0,79}$/;
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const TRACE = /trace;desc="([0-9a-f]{16})"/;
const TURN_CONTEXT = Symbol.for("wolfpack.turnContext");
const turnThread = () => (globalThis as { [TURN_CONTEXT]?: AsyncLocalStorage<{ threadId: string }> })[TURN_CONTEXT]?.getStore()?.threadId;

interface Scope {
  thread: string;
  msg?: string;
  disposition?: string;
  done: boolean;
}
type Submitted = { req: IncomingMessage; thread: string } & (
  | { res: ServerResponse }
  | { conversation: string; ack: { messageId: string; disposition: string } }
);
interface Call {
  request: object;
}
interface EngineBatch {
  thread: string;
  conversation: string;
  batch: readonly {
    type: string;
    inputs?: unknown[];
    record?: { id: unknown; type: string; status: string };
    entry?: { kind?: string };
    message?: { role?: string; content?: unknown };
    changes?: { type: string }[];
    toolCallId?: string;
    toolName?: string;
  }[];
}
interface Sent {
  type: string;
  id: number | string;
  threadId: string;
  turnId?: string;
  reason?: string;
}

const hasText = (content: unknown) => Array.isArray(content) && content.some((b: { type?: string; text?: string }) => b.type === "text" && !!b.text);

export const wolfTurns: Probe = (emit) => {
  const scopes = new AsyncLocalStorage<Scope>();
  const submits = new WeakMap<IncomingMessage, Scope>();
  const inputs = new Map<string, { msg: string; queuedAt?: number; placed?: boolean }[]>();
  const threads = new Map<string, string>();
  const placed = new Map<string, number>();
  const turns = new Map<string, string>();
  const requests = new Map<string, { n: number; t: number; from: number; first?: number }>();
  const carried = new Map<string, { n: number; inputs: number[] }[]>();
  let requestCount = 0;
  const tools = new Map<string, { t: number; from: number; name: string }>();
  const unanswered = new Set<string>();
  const calls = new WeakMap<object, { fact: Fact; from: number }>();
  const subscriptions: [string, (message: never) => void][] = [];
  const on = <M>(channel: string, handle: (message: M) => void) => {
    const safe = (message: unknown) => quietly(() => handle(message as M));
    subscriptions.push([channel, safe]);
    subscribe(channel, safe);
  };
  const idsOf = (thread: string, msg?: string) => ({ thread, ...(msg ? { msg } : {}) });
  const turnIds = (thread: string) => {
    const turn = turns.get(thread);
    return { thread, ...(turn ? { seq: Number(turn.slice("turn-".length)) } : {}) };
  };

  const answer = (key: string, thread: string) => {
    const sent = inputs.get(key);
    const at = placed.get(key);
    if (!sent || at === undefined) return;
    for (const input of sent) {
      if (input.placed) continue;
      input.placed = true;
      const { msg, queuedAt } = input;
      emit({ t: at, kind: "event", name: "input.placed", ids: idsOf(thread, msg) });
      if (queuedAt !== undefined)
        emit({ t: queuedAt, kind: "span", name: "wait", ms: Math.max(0, at - queuedAt), ids: idsOf(thread, msg), tags: { stage: "queued-behind-turn" } });
    }
    placed.delete(key);
  };

  on<Submitted>("wolfpack:wolf.submit", (m) => {
    if ("res" in m) {
      const t = Date.now();
      const from = performance.now();
      const header = m.req.headers["idempotency-key"];
      const scope: Scope = { thread: m.thread, ...(typeof header === "string" && ID.test(header) ? { msg: header } : {}), done: false };
      submits.set(m.req, scope);
      scopes.enterWith(scope);
      m.res.once("close", () =>
        quietly(() => {
          scope.done = true;
          const stage = scope.disposition ?? "refused";
          emit({ t, kind: "span", name: "submit", ms: performance.now() - from, ids: idsOf(scope.thread, scope.msg), tags: { stage } });
        }),
      );
      return;
    }
    const scope = submits.get(m.req);
    if (!scope) return;
    scope.disposition = m.ack.disposition;
    threads.set(m.conversation, m.thread);
    if (!scope.msg) return;
    const key = `${m.thread} ${m.ack.messageId}`;
    const queued = m.ack.disposition !== "started" && !placed.has(key);
    inputs.set(key, [{ msg: scope.msg, ...(queued ? { queuedAt: Date.now() } : {}) }]);
    answer(key, m.thread);
  });

  on<{ thread: string; from: (number | undefined)[]; to: string }>("wolfpack:wolf.resent", ({ thread, from, to }) => {
    const moved = from.flatMap((id) => inputs.get(`${thread} ${id}`) ?? []);
    if (!moved.length) return;
    for (const { msg } of moved) emit({ t: Date.now(), kind: "event", name: "input.resent", ids: idsOf(thread, msg) });
    for (const id of from) inputs.delete(`${thread} ${id}`);
    const key = `${thread} ${Number(to)}`;
    inputs.set(key, moved);
    answer(key, thread);
  });

  on<{ wait: string; thread: string; t: number; ms: number }>("wolfpack:wolf.wait", ({ wait, thread, t, ms }) => {
    const scope = scopes.getStore();
    const msg = scope && !scope.done && scope.thread === thread ? scope.msg : undefined;
    emit({ t, kind: "span", name: "wait", ms, ids: idsOf(thread, msg), tags: { stage: wait } });
  });

  on<{ conversation: string; inputs: number[]; attempt: number }>("wolfpack:wolf.model", ({ conversation, inputs: ids, attempt }) => {
    const n = ++requestCount;
    requests.set(conversation, { n, t: Date.now(), from: performance.now() });
    carried.set(conversation, [...(carried.get(conversation) ?? []), { n, inputs: ids }]);
    const thread = threads.get(conversation);
    if (thread) unanswered.add(thread);
    if (attempt > 1) emit({ t: Date.now(), kind: "event", name: "model.retry", ids: { ...(thread ? { thread } : {}), seq: n } });
  });

  on<EngineBatch>("wolfpack:wolf.engine", ({ thread, conversation, batch }) => {
    threads.set(conversation, thread);
    for (const e of batch) {
      const request = requests.get(conversation);
      if (e.type === "run_start") turns.set(thread, `turn-${Number(e.inputs![0])}`);
      else if (e.type === "run_end") {
        const stage = `turn-${Number(e.inputs![0])}`;
        for (const input of e.inputs!) {
          const first = carried.get(conversation)?.find((r) => r.inputs.includes(Number(input)));
          for (const { msg } of inputs.get(`${thread} ${Number(input)}`) ?? []) {
            emit({ t: Date.now(), kind: "event", name: "reply", ids: idsOf(thread, msg), tags: { stage } });
            if (first) emit({ t: Date.now(), kind: "event", name: "input.model", ids: { ...idsOf(thread, msg), seq: first.n }, tags: { stage } });
          }
        }
        carried.delete(conversation);
        turns.delete(thread);
      } else if (e.type === "compaction_start") {
        emit({ t: Date.now(), kind: "event", name: "model.compaction", ids: { thread } });
      } else if (e.type === "submission" && e.record!.type === "input" && (e.record!.status === "placed" || e.record!.status === "done")) {
        const key = `${thread} ${Number(e.record!.id)}`;
        if (!placed.has(key) && (e.record!.status === "placed" || inputs.get(key)?.some((i) => i.queuedAt !== undefined))) placed.set(key, Date.now());
        answer(key, thread);
      } else if (e.type === "tool_execution_start") {
        const name = TOKEN.test(`tool.${e.toolName}`) ? `tool.${e.toolName}` : "tool";
        tools.set(e.toolCallId!, { t: Date.now(), from: performance.now(), name });
      } else if (e.type === "tool_execution_end") {
        const tool = tools.get(e.toolCallId!);
        tools.delete(e.toolCallId!);
        if (tool) emit({ t: tool.t, kind: "span", name: "wait", ms: performance.now() - tool.from, ids: turnIds(thread), tags: { stage: tool.name } });
      } else if (request && (e.type === "message_start" || e.type === "message_update")) {
        const text =
          e.type === "message_start" ? e.message!.role === "assistant" && hasText(e.message!.content) : e.changes!.some((c) => c.type.startsWith("text"));
        if (text) request.first ??= performance.now() - request.from;
      } else if (request && e.type === "message_end" && e.entry!.kind === "pi.assistant") {
        const turn = turns.get(thread);
        const tags = turn ? { tags: { stage: turn } } : {};
        const ids = { thread, seq: request.n };
        if (request.first !== undefined) emit({ t: request.t, kind: "span", name: "model.first-text", ms: request.first, ids, ...tags });
        emit({ t: request.t, kind: "span", name: "model.request", ms: performance.now() - request.from, ids, ...tags });
        requests.delete(conversation);
      }
    }
  });

  on<Sent>("wolfpack:wolf.sent", (e) => {
    const first = e.type === "text-delta" && unanswered.delete(e.threadId);
    if (!first && e.type !== "turn-start" && e.type !== "turn-end") return;
    const seq = Number(e.id);
    emit({
      t: Date.now(),
      kind: "event",
      name: first ? "sent.first-text" : e.type === "turn-end" ? `sent.turn-end.${e.reason}` : `sent.${e.type}`,
      ids: { thread: e.threadId, ...(Number.isFinite(seq) ? { seq } : {}) },
      ...(e.turnId && TOKEN.test(e.turnId) ? { tags: { stage: e.turnId } } : {}),
    });
  });

  const hub = process.env.WORK_ENDPOINT && new URL(process.env.WORK_ENDPOINT).origin;
  on<Call & { request: { origin: unknown; method: string; headers: string[] | string } }>("undici:request:create", ({ request }) => {
    if (!hub || String(request.origin) !== hub) return;
    const scope = scopes.getStore();
    const during = scope && !scope.done ? scope : undefined;
    const sent = Array.isArray(request.headers) ? request.headers : [];
    const named = sent[sent.findIndex((h) => String(h).toLowerCase() === "x-wolfpack-thread-id") + 1];
    const header = sent.some((h) => String(h).toLowerCase() === "x-wolfpack-thread-id") && ID.test(String(named)) ? String(named) : undefined;
    const ofTurn = turnThread() ?? (during ? undefined : header);
    const ids = ofTurn ? turnIds(ofTurn) : during ? idsOf(during.thread, during.msg) : {};
    const stage = request.method === "GET" ? "hub-read" : "hub-write";
    calls.set(request, { fact: { t: Date.now(), kind: "span", name: "wait", ids, tags: { stage } }, from: performance.now() });
  });
  on<Call & { response: { headers: Buffer[] } }>("undici:request:headers", ({ request, response }) => {
    const call = calls.get(request);
    if (!call) return;
    const at = response.headers.findIndex((h, i) => i % 2 === 0 && String(h).toLowerCase() === "server-timing");
    const trace = at < 0 ? undefined : TRACE.exec(String(response.headers[at + 1]))?.[1];
    if (trace) call.fact.trace = trace;
  });
  const ended = ({ request }: Call) => {
    const call = calls.get(request);
    if (!call) return;
    calls.delete(request);
    emit({ ...call.fact, ms: performance.now() - call.from });
  };
  on<Call>("undici:request:trailers", ended);
  on<Call>("undici:request:error", ended);

  return {
    stop: () => {
      for (const [channel, handle] of subscriptions) unsubscribe(channel, handle as (message: unknown) => void);
      scopes.disable();
    },
  };
};
