/**
 * A thread event as sent on the stream. The hub drops a stream whose unfinished block passes 1 MiB, and the same event
 * comes back on every reconnect, so no event may be bigger. In order: a snapshot keeps only the newest messages that fit
 * (the client reads older ones through `before`), long strings are cut, then bulky structures are replaced or dropped.
 * A card is never shortened: it is sent whole or left out, and so are the answers saved on it.
 * Ids are never cut, so cursors resume as before, and the thread read (`GET /v1/threads/:id`) still returns everything.
 */
import type { PendingCard, ThreadDetail, ThreadEvent, ThreadMessage } from "@wolfpack/protocol";
import { sliceSafe } from "./messages.js";

/** Under the hub's 1 MiB, with room for the SSE framing. */
const EVENT_MAX_BYTES = 768 * 1024;
/** Cut strings never go below this, so names and timestamps stay whole. */
const MIN_STRING = 256;
/** Structures over this are replaced or dropped when cutting strings is not enough. */
const BULK = 4096;
const MARKER = { _truncated: true };

const fits = (json: string): boolean => Buffer.byteLength(json) <= EVENT_MAX_BYTES;

/** The event's JSON, or undefined when nothing valid under the limit can stand in for it (then it is not sent). */
export function eventJson(ev: ThreadEvent): string | undefined {
  const json = JSON.stringify(ev);
  if (fits(json)) return json;
  const paged = ev.type === "snapshot" ? { ...ev, thread: newestThatFit(ev.thread, !!ev.inFlight) } : ev;
  const cut = cutToFit(paged);
  if (cut) return cut;
  const light = withoutBulk(paged);
  const lightCut = cutToFit(light);
  if (lightCut) return lightCut;
  for (let keep = 512; keep >= 1; keep = Math.floor(keep / 2)) {
    const short = cutToFit(shortLists(light, keep));
    if (short) return short;
  }
  if (light.type !== "snapshot") return undefined;
  return lastResort(cutStrings(shortLists(light, 1), MIN_STRING) as typeof light);
}

/** The event with its long strings cut just enough to fit; undefined when even the shortest cut is too big. */
function cutToFit(ev: ThreadEvent): string | undefined {
  const whole = JSON.stringify(ev);
  if (fits(whole)) return whole;
  let best = JSON.stringify(cutStrings(ev, MIN_STRING));
  if (!fits(best)) return undefined;
  for (let low = MIN_STRING, high = EVENT_MAX_BYTES; high - low > 8 * 1024;) {
    const mid = Math.floor((low + high) / 2);
    const tried = JSON.stringify(cutStrings(ev, mid));
    if (fits(tried)) [low, best] = [mid, tried];
    else high = mid;
  }
  return best;
}

/**
 * The thread with only its newest messages, marked as paged. With a turn in flight the client takes the trailing message
 * as the live turn, so what precedes it stays too (from the turn's prompt), and there is history to page back from.
 */
function newestThatFit(thread: ThreadDetail, inFlight: boolean): ThreadDetail {
  const all = thread.messages;
  let keepFrom = all.length - 1;
  if (inFlight) {
    const prompt = all.map((m, i) => (i < all.length - 1 && m.role === "user" ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
    keepFrom = prompt >= 0 ? prompt : all.length - 2;
  }
  const sizes = all.map((m) => Buffer.byteLength(JSON.stringify(m)) + 1);
  // The paging fields are added below, so they count here; the cursor is a message id.
  const paging = Buffer.byteLength(JSON.stringify({ hasMore: true, cursor: "" })) + all.reduce((n, m) => Math.max(n, m.id.length), 0);
  let size = Buffer.byteLength(JSON.stringify(thread)) + paging;
  let start = 0;
  while (size > EVENT_MAX_BYTES && start < keepFrom) size -= sizes[start++]!;
  return fromMessage(thread, start);
}

function fromMessage(thread: ThreadDetail, start: number): ThreadDetail {
  if (start <= 0) return thread;
  const messages = thread.messages.slice(start);
  return { ...thread, messages, hasMore: true, cursor: messages[0]!.id };
}

/** A copy with every string but ids, cards and saved answers cut to `max`; a tool call that lost text is marked the way a capped one is. */
function cutStrings(value: unknown, max: number): unknown {
  if (typeof value === "string") return value.length <= max ? value : `${sliceSafe(value, max)}…`;
  if (Array.isArray(value)) return value.map((v) => cutStrings(v, max));
  if (!value || typeof value !== "object") return value;
  const { callId, raisedAt } = value as { callId?: unknown; raisedAt?: unknown };
  // A pending card stays whole; on a tool call or a settled card, so do the card and what was answered on it.
  if (typeof callId === "string" && typeof raisedAt === "string") return value;
  const update = (value as { type?: unknown }).type === "tool-update";
  const out: Record<string, unknown> = Object.fromEntries(
    Object.entries(value).map(([k, v]) => {
      if (typeof v === "string" && /^(id|cursor)$|Id$/.test(k)) return [k, v];
      if (typeof callId === "string" && /^(card|answer|pageAnswers|draft)$/.test(k)) return [k, v];
      if (update && k === "output" && typeof v === "string") return [k, tail(v, max)];
      return [k, cutStrings(v, max)];
    }),
  );
  const call = value as { callId?: unknown; args?: unknown; result?: unknown };
  if (typeof call.callId === "string") {
    if (typeof call.result === "string" && out.result !== call.result) out.resultTruncated = true;
    if (call.args && typeof call.args === "object" && JSON.stringify(call.args) !== JSON.stringify(out.args)) out.args = { ...(out.args as object), ...MARKER };
  }
  return out;
}

/** The last `max` characters, not starting on half a surrogate pair. */
function tail(s: string, max: number): string {
  if (s.length <= max) return s;
  const end = s.slice(-max);
  return `…${/^[\udc00-\udfff]/.test(end) ? end.slice(1) : end}`;
}

const bulky = (v: unknown): boolean => v !== undefined && JSON.stringify(v).length > BULK;

/** A copy of `o` without those of `keys` that are bulky (all optional in the protocol). */
function drop<T extends object>(o: T, keys: readonly (keyof T)[]): T {
  const out = { ...o };
  for (const k of keys) if (bulky(out[k])) delete out[k];
  return out;
}

function lightMessage(m: ThreadMessage): ThreadMessage {
  return {
    ...m,
    ...(m.tools ? { tools: m.tools.map((c) => drop(bulky(c.args) ? { ...c, args: MARKER } : c, ["card", "answer", "pageAnswers"])) } : {}),
    ...(m.objects ? { objects: m.objects.map((o) => (bulky(o.data) ? { ...o, data: MARKER } : o)) } : {}),
  };
}

/** A pending card without bulky `meta`, which is facts for the console; what the owner reads or answered stays. */
const lightCard = (p: PendingCard): PendingCard => ({ ...p, card: drop(p.card, ["meta"]) });

function withoutBulk(ev: ThreadEvent): ThreadEvent {
  switch (ev.type) {
    case "tool-start":
      return bulky(ev.args) ? { ...ev, args: MARKER } : ev;
    case "object-upsert":
      return bulky(ev.data) ? { ...ev, data: MARKER } : ev;
    case "card-pending":
      return { ...ev, card: lightCard(ev.card) };
    case "card-settled":
      return drop(ev, ["pageAnswers", "draft"]);
    case "message":
      return { ...ev, message: lightMessage(ev.message) };
    case "snapshot": {
      const { messages, pendingCards } = ev.thread;
      const cards = pendingCards ? { pendingCards: pendingCards.map(lightCard) } : {};
      return { ...ev, thread: { ...ev.thread, messages: messages.map(lightMessage), ...cards } };
    }
    default:
      return ev;
  }
}

/** Thousands of tool calls, objects or files in one message: keep the latest calls and objects, the first files. */
function shortLists(ev: ThreadEvent, keep: number): ThreadEvent {
  const short = (m: ThreadMessage): ThreadMessage => ({
    ...m,
    ...(m.tools ? { tools: m.tools.slice(-keep) } : {}),
    ...(m.objects ? { objects: m.objects.slice(-keep) } : {}),
    ...(m.attachments ? { attachments: m.attachments.slice(0, keep) } : {}),
  });
  if (ev.type === "message") return { ...ev, message: short(ev.message) };
  if (ev.type === "snapshot") return { ...ev, thread: { ...ev.thread, messages: ev.thread.messages.map(short) } };
  return ev;
}

/**
 * A snapshot still too big: give up older messages down to the last two, then carry only the oldest pending cards that
 * fit. Answering one makes the client read the thread again, which lists every card.
 */
function lastResort(ev: Extract<ThreadEvent, { type: "snapshot" }>): string | undefined {
  const floor = Math.max(0, ev.thread.messages.length - (ev.inFlight ? 2 : 1));
  let thread = ev.thread;
  for (let start = 1; start <= floor; start = start * 2) {
    thread = fromMessage(ev.thread, start);
    const json = JSON.stringify({ ...ev, thread });
    if (fits(json)) return json;
  }
  thread = fromMessage(ev.thread, floor);
  let size = Buffer.byteLength(JSON.stringify({ ...ev, thread: { ...thread, pendingCards: [] } }));
  const pendingCards = (thread.pendingCards ?? []).filter((p) => {
    const next = size + Buffer.byteLength(JSON.stringify(p)) + 1;
    if (next > EVENT_MAX_BYTES) return false;
    size = next;
    return true;
  });
  const json = JSON.stringify({ ...ev, thread: { ...thread, pendingCards } });
  return fits(json) ? json : undefined;
}
