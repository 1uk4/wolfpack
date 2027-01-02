// Pure state of the thread view: a reducer from the SDK's ThreadEvent to what the page shows. No I/O, no React.
import type { PendingCard, ThreadDetail, ThreadEvent, ThreadMessage } from "@wolfpack/protocol";

/** A tool call; `ended` is set at tool-end (a live call with only partial output is still running). */
export type ToolCall = NonNullable<ThreadMessage["tools"]>[number] & { ended?: boolean };

/** The assistant turn in flight: text so far and its tool calls. Becomes a message at turn-end. */
export interface LiveTurn {
  turnId: string;
  text: string;
  thinking: string;
  tools: ToolCall[];
  /** Name of the tool call the model is writing now (its arguments still stream); cleared by tool-start, text and turn-end. */
  writing?: string;
}

export interface ThreadView {
  /** Null until the first snapshot or detail arrives. */
  thread: Omit<ThreadDetail, "messages" | "pendingCards"> | null;
  messages: ThreadMessage[];
  live: LiveTurn | null;
  cards: PendingCard[];
  busy: boolean;
  /** Id of the last event folded in; an event with id <= this is dropped (except a snapshot). */
  lastEventId: number;
  error: string | null;
}

export const emptyThreadView: ThreadView = { thread: null, messages: [], live: null, cards: [], busy: false, lastEventId: 0, error: null };

type InFlight = { turnId: string; text: string; thinking?: string };

const idNumber = (id: string): number => Number(/^(?:entry|turn)-(\d+)$/.exec(id)?.[1] ?? NaN);
const joined = (text: string): string => text.replaceAll("\n\n", "");

/** Where the running turn starts in a stored reply's text. Streamed rounds lack the blank line stored ones have between them. */
function ownTextStart(text: string, live: string): number {
  for (let i = 0; i < text.length;) {
    if (joined(live).startsWith(joined(text.slice(i)))) return i;
    const gap = text.indexOf("\n\n", i);
    if (gap < 0) break;
    i = gap + 2;
  }
  return text.length;
}

function splitTail(tail: ThreadMessage, inFlight: InFlight, turnStartedAt: string | undefined): { before?: ThreadMessage; own?: ThreadMessage } {
  const started = Date.parse(turnStartedAt ?? "");
  const tools = tail.tools ?? [];
  if (tools.length === 0) return Date.parse(tail.at) >= started ? { own: tail } : { before: tail };
  const resumedTextless = tail.text === "" && !(idNumber(tail.id) < idNumber(inFlight.turnId));
  if (!(Date.parse(tail.at) < started) || resumedTextless) return { own: tail };
  const start = ownTextStart(tail.text, inFlight.text);
  if (start === 0 && tail.text !== "") return { own: tail };
  const isOwn = (t: ToolCall) => (t.result === undefined && !t.card) || (t.textOffset ?? 0) > start || (start < tail.text.length && t.textOffset === start);
  const own = tools.filter(isOwn).map((t) => ({ ...t, textOffset: Math.max(0, (t.textOffset ?? 0) - start) }));
  const text = start < tail.text.length ? tail.text.slice(0, start - 2) : tail.text;
  return { before: { ...tail, text, tools: tools.filter((t) => !isOwn(t)) }, own: { ...tail, tools: own } };
}

/** A thread read through getThread: the same rebuild a snapshot does. */
export function viewFromDetail(detail: ThreadDetail, inFlight?: InFlight): ThreadView {
  const { messages, pendingCards, ...thread } = detail;
  // The trailing message may hold part of the turn in flight (rounds with no message between them share a row): that part is the live turn's, or turn-end adds it twice.
  const tail = messages[messages.length - 1];
  const split = inFlight && detail.busy && tail?.role === "assistant" && !tail.compaction ? splitTail(tail, inFlight, detail.turnStartedAt) : undefined;
  return {
    thread,
    messages: split ? [...messages.slice(0, -1), ...(split.before ? [split.before] : [])] : messages,
    live: inFlight
      ? {
          turnId: inFlight.turnId,
          text: inFlight.text,
          thinking: inFlight.thinking ?? "",
          tools: (split?.own?.tools ?? []).map((t) => (t.result !== undefined ? { ...t, ended: true } : t)),
        }
      : null,
    cards: pendingCards ?? [],
    busy: detail.busy,
    lastEventId: detail.lastEventId,
    error: null,
  };
}

function cutResumedTurn(row: ThreadMessage, live: LiveTurn): ThreadMessage {
  const first = live.tools[0];
  const tools = row.tools ?? [];
  const i = tools.findLastIndex((t) => t.callId === first?.callId);
  if (i < 0 || !tools.slice(0, i).some((t) => t.card) || !tools.slice(i).every((t, n) => t.callId === live.tools[n]?.callId)) return row;
  const end = tools[i]!.textOffset;
  const own = first!.textOffset;
  if (end === undefined || own === undefined) return row;
  const head = row.text.slice(0, Math.max(0, end - own));
  const sure = end >= own && row.text.slice(head.length, end) === live.text.slice(0, own) && (own === 0 || head === "" || head.endsWith("\n\n"));
  return { ...row, tools: tools.slice(0, i), text: sure ? head.replace(/\n\n$/, "") : row.text };
}

export function keepLive(view: ThreadView, detail: ThreadDetail): ThreadView {
  const since = Date.parse(detail.turnStartedAt ?? "");
  const prior = detail.messages.findLast((m) => m.role === "assistant" && m.compaction === undefined && Date.parse(m.at) < since);
  const next = detail.messages[detail.messages.indexOf(prior!) + 1];
  const prompted = next?.role === "user" && !(Date.parse(next.at) > since);
  const messages = detail.messages.flatMap((m) => {
    if (m === prior) return [prompted ? m : cutResumedTurn(m, view.live!)];
    if (m.role !== "assistant" || m.compaction !== undefined || !(Date.parse(m.at) >= since)) return [m];
    const { tools: _t, ...row } = m;
    return m.objects ? [{ ...row, text: "" }] : [];
  });
  return { ...viewFromDetail({ ...detail, messages }), live: view.live, lastEventId: view.lastEventId };
}

const upsertTool = (tools: ToolCall[], callId: string, patch: (t: ToolCall | undefined) => ToolCall): ToolCall[] => {
  const i = tools.findIndex((t) => t.callId === callId);
  if (i < 0) return [...tools, patch(undefined)];
  return tools.map((t, j) => (j === i ? patch(t) : t));
};

/** Folds into the turn in flight. Only turn-start (or a snapshot's inFlight) opens a turn: an event with no matching turn is ignored. */
const withLive = (s: ThreadView, turnId: string, f: (l: LiveTurn) => LiveTurn): ThreadView =>
  s.live && s.live.turnId === turnId ? { ...s, live: f(s.live), busy: true } : s;

export function reduceThread(state: ThreadView, event: ThreadEvent): ThreadView {
  if (event.type === "snapshot") return viewFromDetail({ ...event.thread, lastEventId: event.upToId }, event.inFlight);
  if (event.id <= state.lastEventId) return state;
  const s = { ...state, lastEventId: event.id };
  switch (event.type) {
    case "turn-start":
      return { ...s, busy: true, error: null, live: { turnId: event.turnId, text: "", thinking: "", tools: [] } };
    case "text-delta":
      return withLive(s, event.turnId, ({ writing: _w, ...l }) => ({ ...l, text: l.text + event.text }));
    case "tool-writing":
      return withLive(s, event.turnId, (l) => ({ ...l, writing: event.name }));
    case "thinking-delta":
      return withLive(s, event.turnId, (l) => ({ ...l, thinking: l.thinking + event.text }));
    case "tool-start":
      return withLive(s, event.turnId, ({ writing: _w, ...l }) => ({
        ...l,
        tools: upsertTool(l.tools, event.callId, (t) => ({
          ...t,
          callId: event.callId,
          name: event.name,
          args: event.args,
          textOffset: t?.textOffset ?? l.text.length,
        })),
      }));
    case "tool-update":
      return withLive(s, event.turnId, (l) => ({
        ...l,
        tools: upsertTool(l.tools, event.callId, (t) => ({ callId: event.callId, name: t?.name ?? "", args: t?.args, ...t, result: event.output })),
      }));
    case "tool-end":
      return withLive(s, event.turnId, (l) => ({
        ...l,
        tools: upsertTool(l.tools, event.callId, (t) => ({
          callId: event.callId,
          name: t?.name ?? "",
          args: t?.args,
          ...t,
          result: event.result,
          isError: event.isError,
          ended: true,
        })),
      }));
    case "turn-end": {
      const l = s.live;
      const done: ThreadMessage[] =
        l && (l.text !== "" || l.tools.length > 0)
          ? [{ id: `live-${l.turnId}`, role: "assistant", text: l.text, at: event.at, ...(l.tools.length > 0 ? { tools: l.tools } : {}) }]
          : [];
      return { ...s, busy: false, live: null, messages: [...s.messages, ...done] };
    }
    case "error":
      return { ...s, error: event.message };
    case "card-pending": {
      const i = s.cards.findIndex((c) => c.callId === event.card.callId);
      return { ...s, cards: i < 0 ? [...s.cards, event.card] : s.cards.map((c, j) => (j === i ? event.card : c)) };
    }
    case "card-settled":
      return { ...s, cards: s.cards.filter((c) => c.callId !== event.callId) };
    case "message":
      return s.messages.some((m) => m.id === event.message.id) ? s : { ...s, messages: [...s.messages, event.message] };
    default:
      // object-upsert and object-pin: structured objects are rendered with the turn work (task 10).
      return s;
  }
}

/**
 * What the thread is doing now, for the status line. Never empty during a turn: Writing <tool>… while a call's arguments
 * stream, Running <tool>… while a tool runs, Thinking… before the first output or while thinking, otherwise Working….
 * Null when no turn is in flight.
 */
export function activityLabel(view: Pick<ThreadView, "live" | "busy">): string | null {
  const l = view.live;
  if (!l) return view.busy ? "Working…" : null;
  if (l.writing) return `Writing ${l.writing}…`;
  const running = [...l.tools].reverse().find((t) => !t.ended && t.name);
  if (running) return `Running ${running.name}…`;
  if (l.text === "" && l.tools.length === 0) return "Thinking…";
  return "Working…";
}
