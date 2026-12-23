import { hostAllows, type ViewerHost } from "../../../shared/viewer/viewer-host";

export interface ClickLike {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
}

/** Pane route path -> viewer kind: a KB entry and a work item are the two kinds a link can open. */
const KIND_OF_PATH: Record<string, string> = { "/kb/entry": "kb", "/work": "work" };

/**
 * The viewer target of a click on a link (SH-11.15): a plain left click on a KB entry or work link, when the host allows that kind.
 * A modified click, a non-left button, a prevented event, any other link or a kind the host does not allow is null (the real href stays).
 */
export function viewerLinkTarget(href: string | null | undefined, e: ClickLike, host: Pick<ViewerHost, "allowedKinds">): { kind: string; id: string } | null {
  if (!href || e.button !== 0 || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
  const hash = href.indexOf("#");
  if (hash < 0) return null;
  const route = href.slice(hash + 1);
  const q = route.indexOf("?");
  const kind = KIND_OF_PATH[q < 0 ? route : route.slice(0, q)];
  const id = q < 0 ? null : new URLSearchParams(route.slice(q + 1)).get("id");
  if (!kind || !id || !hostAllows(host, kind)) return null;
  return { kind, id };
}
