import { hostAllows, type ViewerHost } from "../../../shared/viewer/viewer-host";
import { parseFrameDescriptor, type ViewDescriptor } from "../../../shared/viewer/view-descriptor";

export interface ViewBlock {
  type: string;
  objectId: string;
  rev: number;
  data?: unknown;
}

/** Open-on-arrival rule (TH-20.8, TH-22.5): only a new object/rev, on the thread that is on screen, on a wide viewport. */
export function shouldOpenOnArrival(a: { isNew: boolean; onScreen: boolean; viewportWide: boolean }): boolean {
  return a.isNew && a.onScreen && a.viewportWide;
}

/** The view objects not yet in `seen` (keyed objectId:rev), all marked seen. While not `live` (first render, history replay) none is returned. */
export function viewArrivals(
  blocks: readonly ViewBlock[],
  seen: Set<string>,
  live: boolean,
  wolf: string,
  host?: Pick<ViewerHost, "allowedKinds">,
): ViewDescriptor[] {
  const out: ViewDescriptor[] = [];
  for (const b of blocks) {
    if (b.type !== "view") continue;
    const key = `${b.objectId}:${b.rev}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!live) continue;
    const d = b.data as { kind?: unknown; id?: unknown; title?: unknown } | undefined;
    if (host && typeof d?.kind === "string" && !hostAllows(host, d.kind)) continue;
    if (d?.kind === "frame") {
      const f = parseFrameDescriptor({ ...d, rev: b.rev }, wolf);
      if (f) out.push(f);
    } else if (d && typeof d.kind === "string" && typeof d.id === "string") {
      out.push({ kind: d.kind, id: d.id, ...(typeof d.title === "string" ? { title: d.title } : {}) });
    }
  }
  return out;
}
