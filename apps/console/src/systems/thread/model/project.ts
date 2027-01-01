// Projection: the SDK thread model (ThreadView) to the messages and parts the transcript draws. Pure.
import type { ThreadMessage } from "@wolfpack/protocol";
import { parseToolOutcome, parseWolfMessage } from "./thread-message";
import { activityLabel, type LiveTurn, type ThreadView, type ToolCall } from "./index";
import { ATTACHMENTS_PART, THREAD_COMPACTION_PART, type ViewMessage, type ViewPart } from "./view-types";

const ATTACHED_LINE = /^\[Attached image: .*\]\s*$/;

/** The model-facing text ends with `[Attached image: <path>]` lines; the reader sees the chips instead. */
export function userText(text: string): string {
  return text
    .split("\n")
    .filter((l) => !ATTACHED_LINE.test(l))
    .join("\n")
    .trimEnd();
}

/** True when the text carries an attached-image line (the message was sent with an image). */
export const hasAttachedLine = (text: string): boolean => text.split("\n").some((l) => ATTACHED_LINE.test(l));

function toolPart(t: ToolCall, live: boolean): ViewPart {
  const part: ViewPart = { type: `tool-${t.name}`, toolCallId: t.callId, input: t.args, state: "input-available" };
  if (t.isError) {
    part.state = "output-error";
    part.errorText = t.result ?? "";
  } else if (live && !t.ended) {
    part.state = "input-streaming";
    if (t.result !== undefined) part.output = t.result;
  } else if (t.result !== undefined) {
    part.state = "output-available";
    part.output = t.result;
  }
  return part;
}

interface Anchored {
  offset: number | undefined;
  part: ViewPart;
}

/** Text split at each anchored part's offset (in sorted order); parts without an offset come after all the text. */
function interleave(id: string, text: string, items: Anchored[]): ViewPart[] {
  const sorted = items.map((it, i) => ({ ...it, i })).sort((a, b) => (a.offset ?? Infinity) - (b.offset ?? Infinity) || a.i - b.i);
  const parts: ViewPart[] = [];
  let cursor = 0;
  let n = 0;
  const pushText = (to: number) => {
    const slice = text.slice(cursor, to);
    if (slice !== "") parts.push({ type: "text", id: `${id}-t${n++}`, text: slice });
    cursor = Math.max(cursor, to);
  };
  for (const it of sorted) {
    if (it.offset !== undefined) pushText(Math.max(0, Math.min(Number.isNaN(it.offset) ? 0 : it.offset, text.length)));
    else if (cursor < text.length) pushText(text.length);
    parts.push(it.part);
  }
  if (cursor < text.length) pushText(text.length);
  return parts;
}

function projectOne(m: ThreadMessage): ViewMessage {
  if (m.compaction) return { id: m.id, role: m.role, parts: [{ type: THREAD_COMPACTION_PART, id: `${m.id}-c`, data: m.compaction }] };
  if (m.role === "user") {
    const parts: ViewPart[] = [];
    // Another wolf's or a service's text is shown as written: a line of it that looks like an attachment is not one.
    const outside = parseWolfMessage(m.text) !== undefined || parseToolOutcome(m.text) !== undefined;
    const text = outside ? m.text : userText(m.text);
    if (text !== "") parts.push({ type: "text", id: `${m.id}-t0`, text });
    // No metadata to draw a thumbnail from: a neutral note instead of the raw path.
    if (!outside && !m.attachments?.length && hasAttachedLine(m.text)) parts.push({ type: "text", id: `${m.id}-t1`, text: "(image attached)" });
    if (m.attachments?.length) parts.push({ type: ATTACHMENTS_PART, id: `${m.id}-a`, data: m.attachments });
    return { id: m.id, role: "user", parts };
  }
  const items: Anchored[] = [
    ...(m.tools ?? []).map((t) => ({ offset: t.textOffset, part: toolPart(t, false) })),
    ...(m.objects ?? []).map((o) => ({
      offset: o.textOffset,
      part: {
        type: "object",
        id: o.objectId,
        objectId: o.objectId,
        objectType: o.type,
        rev: o.rev,
        data: o.data,
        ...(o.seq !== undefined ? { recency: o.seq } : {}),
        ...(o.pinned !== undefined ? { pinned: o.pinned } : {}),
        ...(o.pinRev !== undefined ? { pinRev: o.pinRev } : {}),
      } as ViewPart,
    })),
  ];
  return { id: m.id, role: "assistant", parts: interleave(m.id, m.text, items) };
}

function projectLive(l: LiveTurn): ViewMessage {
  const id = `live-${l.turnId}`;
  const items = l.tools.map((t) => ({ offset: t.textOffset, part: toolPart(t, true) }));
  const parts: ViewPart[] = [{ type: "reasoning", id: `${id}-r`, text: l.thinking, streaming: true }, ...interleave(id, l.text, items)];
  // The status never blanks: a live row at the end names the step unless the last part already shows it (streaming text or a running tool).
  const label = activityLabel({ live: l, busy: true });
  const last = parts[parts.length - 1]!;
  const showsItself = !l.writing && (last.type === "text" || (last.type.startsWith("tool-") && last.state === "input-streaming"));
  if (label && last.type === "reasoning") parts[parts.length - 1] = { ...last, label };
  else if (label && !showsItself) parts.push({ type: "reasoning", id: `${id}-s`, text: "", streaming: true, label });
  return { id, role: "assistant", parts };
}

/** Record messages never change in place (a revision is a new object): one projection per object, so its row can skip rendering. */
const projected = new WeakMap<ThreadMessage, ViewMessage>();

function projectCached(m: ThreadMessage): ViewMessage {
  let out = projected.get(m);
  if (!out) projected.set(m, (out = projectOne(m)));
  return out;
}

/** The transcript of a thread: history in order, then the live turn. A message with no parts is left out (the live turn never is). */
export function projectMessages(view: Pick<ThreadView, "messages" | "live">): ViewMessage[] {
  const out = view.messages.map(projectCached).filter((m) => m.parts.length > 0);
  if (view.live) out.push(projectLive(view.live));
  return out;
}
