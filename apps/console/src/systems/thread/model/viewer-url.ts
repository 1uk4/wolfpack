import { parseViewKey, viewKey } from "../../../shared/viewer/view-descriptor";
import type { ViewerState } from "../../../shared/viewer/viewer-store";

/** The thread address's `view` param (TH-20.12): the viewKey of the top descriptor while the viewer is open. */
export const VIEW_PARAM = "view";

/** The hash (`#/path?a=b`) with `view` set to `topKey`, or removed when null; the path and every other param are kept. */
export function nextHash(hash: string, topKey: string | null): string {
  const q = hash.indexOf("?");
  const path = q < 0 ? hash : hash.slice(0, q);
  const p = new URLSearchParams(q < 0 ? "" : hash.slice(q + 1));
  if (topKey) p.set(VIEW_PARAM, topKey);
  else p.delete(VIEW_PARAM);
  const qs = p.toString();
  return qs ? `${path}?${qs}` : path;
}

/** Load-time merge: a parsable `view` param is pushed on top of the saved stack (no duplicate of the saved top) and opens the viewer. Null when nothing to merge. */
export function mergeOnLoad(saved: ViewerState, param: string | null): ViewerState | null {
  const d = param ? parseViewKey(param) : null;
  if (!d) return null;
  const top = saved.stack[saved.stack.length - 1];
  return { stack: top && viewKey(top) === viewKey(d) ? saved.stack : [...saved.stack, d], open: true };
}
