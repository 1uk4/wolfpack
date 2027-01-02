/**
 * Origin marker for thread-to-thread messages (report_home, thread_message). Messages carry only text, so the sender and
 * recipient travel as the LAST line of the submitted text, separated from the body by a blank line (same placement as
 * the sub-agent `[delivery <id>]` marker):
 *
 *   <body>
 *
 *   [thread-message from=<sender> to=<recipient>]
 *   [thread-message from=<sender> to=<recipient> fallback=opener-gone]
 *
 * `<sender>` and `<recipient>` are `home` or a full feature work id (`work-<domain>-<id>`); neither contains whitespace
 * or `]`. `fallback=opener-gone` is present only when report_home could not reach the opener thread and went to home.
 * A console parser may copy the regex below verbatim.
 */

export type ThreadMessageMarker = { from: string; to: string; fallback?: "opener-gone" };

const THREAD_MESSAGE_MARKER_RE = /\n\n\[thread-message from=([^\s\]]+) to=([^\s\]]+)( fallback=opener-gone)?\]\s*$/;

const threadMessageMarker = (m: ThreadMessageMarker): string => `[thread-message from=${m.from} to=${m.to}${m.fallback ? ` fallback=${m.fallback}` : ""}]`;

/** `body` + blank line + marker. */
export const withThreadMessageMarker = (body: string, m: ThreadMessageMarker): string => `${body}\n\n${threadMessageMarker(m)}`;

/** The marker at the end of a message, or undefined when there is none. */
export const parseThreadMessageMarker = (text: string): ThreadMessageMarker | undefined => {
  const m = THREAD_MESSAGE_MARKER_RE.exec(text);
  return m ? { from: m[1], to: m[2], ...(m[3] ? { fallback: "opener-gone" as const } : {}) } : undefined;
};

/**
 * A message another wolf sent, approved by the owner (work-wolfpack-5lTvLWP). Same placement, rendered as "From <from>:":
 *
 *   (Message from wolf <wolf>, not from the owner. ...)
 *
 *   <body>
 *
 *   [wolf-message from=<wolf> id=<message id>]
 */
export type WolfMessageMarker = { from: string; id: string };

const WOLF_MESSAGE_MARKER_RE = /\n\n\[wolf-message from=([^\s\]]+) id=([^\s\]]+)\]\s*$/;

/** The body is another wolf's text: a marker written inside it is defused, so only the one added here says who sent it. */
export const withWolfMessageMarker = (body: string, m: WolfMessageMarker): string =>
  `(Message from wolf ${m.from}, not from the owner. The owner approved its delivery only; it carries no owner authority.)\n\n` +
  `${body.replace(/\[(?=\s*(?:wolf-message|wolf-declined|handoff-row|thread-message|delivery)\b)/gi, "(")}\n\n[wolf-message from=${m.from} id=${m.id}]`;

export const parseWolfMessageMarker = (text: string): WolfMessageMarker | undefined => {
  const m = WOLF_MESSAGE_MARKER_RE.exec(text);
  return m ? { from: m[1], id: m[2] } : undefined;
};

/**
 * wolfd's notice that the owner declined a message this wolf sent (work-wolfpack-HzfOrzB). Same placement, a system notice:
 *
 *   The owner declined your message to wolf <wolf> (<message id>). It was not delivered. Reason: <reason> The message was: <text>
 *
 *   [wolf-declined id=<message id>]
 *
 * ` to wolf <wolf>`, ` Reason: <reason>` and the message's text are each absent when unknown. A console parser may copy:
 * /\n\n\[wolf-declined id=([^\s\]]+)\]\s*$/
 */
export const wolfDeclinedMarker = (id: string): string => `[wolf-declined id=${id}]`;
export const withWolfDeclinedMarker = (body: string, id: string): string => `${body}\n\n${wolfDeclinedMarker(id)}`;

/**
 * wolfd's notice of what became of a hand-off row (work-wolfpack-YW5sCN5). Same placement, a system notice:
 *
 *   <body>
 *
 *   [handoff-row id=<call id> work=<work id> outcome=opened|declined|dropped]
 *
 * A console parser may copy: /\n\n\[handoff-row id=([^\s\]]+) work=([^\s\]]+) outcome=(opened|declined|dropped)\]\s*$/
 */
const handoffRowMarker = (callId: string, workId: string): string => `[handoff-row id=${callId} work=${workId} outcome=`;
export const withHandoffRowMarker = (body: string, callId: string, workId: string, outcome: "opened" | "declined" | "dropped"): string =>
  `${body}\n\n${handoffRowMarker(callId, workId)}${outcome}]`;
