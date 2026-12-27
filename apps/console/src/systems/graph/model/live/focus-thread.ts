/**
 * The chat bar's "Focus thread" button: which graph node the camera flies to for the thread being spoken to, and how another page asks the graph
 * to do it. Pure; the graph layer owns the camera.
 */
import { hubWorkNodeId } from "./live-targets.ts";

/** Window event the chat bar fires on the graph page; the live layer answers by flying the camera. */
export const FOCUS_THREAD_EVENT = "wolfpack:focus-thread";

export interface FocusThreadRef {
  wolf: string;
  threadId: string;
}

/** The node to centre on: the thread's own feature node, else its bound task, else the wolf's domain node; null when none is on the map. */
export function threadFocusNode(
  t: { feature?: string; bound?: { kind: string; id: string } } | undefined,
  has: (nodeId: string) => boolean,
  domain: string | undefined,
): string | null {
  const hub = t ? hubWorkNodeId(t, has, domain) : null;
  if (hub) return hub;
  return domain && has(`dom:${domain}`) ? `dom:${domain}` : null;
}

/** Off the graph page the button navigates here; the graph reads the param, flies there and clears it. */
export const focusThreadHref = (ref: FocusThreadRef): string => `/graph?focusThread=${encodeURIComponent(`${ref.wolf}/${ref.threadId}`)}`;

/** The thread a `focusThread` param names (wolf is the part before the first slash). */
export function parseFocusThread(param: string | null): FocusThreadRef | null {
  if (!param) return null;
  const cut = param.indexOf("/");
  return cut > 0 && cut < param.length - 1 ? { wolf: param.slice(0, cut), threadId: param.slice(cut + 1) } : null;
}
