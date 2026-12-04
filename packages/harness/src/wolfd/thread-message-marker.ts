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

export const THREAD_MESSAGE_MARKER_RE = /\n\n\[thread-message from=([^\s\]]+) to=([^\s\]]+)( fallback=opener-gone)?\]\s*$/;

export const threadMessageMarker = (m: ThreadMessageMarker): string =>
  `[thread-message from=${m.from} to=${m.to}${m.fallback ? ` fallback=${m.fallback}` : ""}]`;

/** `body` + blank line + marker. */
export const withThreadMessageMarker = (body: string, m: ThreadMessageMarker): string => `${body}\n\n${threadMessageMarker(m)}`;

/** The marker at the end of a message, or undefined when there is none. */
export const parseThreadMessageMarker = (text: string): ThreadMessageMarker | undefined => {
  const m = THREAD_MESSAGE_MARKER_RE.exec(text);
  return m ? { from: m[1], to: m[2], ...(m[3] ? { fallback: "opener-gone" as const } : {}) } : undefined;
};
