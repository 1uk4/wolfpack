import { hostStoreArgs, pageHost } from "../../../shared/viewer/viewer-host";
import { openView, openViewInNewPane } from "../../../shared/viewer/viewer-store";

/** The graph page's viewer host: work items and KB entries only; the address is left alone (the graph owns its own `?focus=`). */
export const graphViewerHost = pageHost("graph", ["work", "kb"], false);
const [HOST_WOLF, HOST_ID] = hostStoreArgs(graphViewerHost);

export interface GraphItemRef {
  kind: "work" | "kb";
  id: string;
  title?: string;
}

/** A graph node id as a viewer ref: `work:<id>` is a work item, `ent:<id>` a KB entry; any other node kind is null. */
export function graphItemOf(nodeId: string): GraphItemRef | null {
  if (nodeId.startsWith("work:") && nodeId.length > 5) return { kind: "work", id: nodeId.slice(5) };
  if (nodeId.startsWith("ent:") && nodeId.length > 4) return { kind: "kb", id: nodeId.slice(4) };
  return null;
}

/** Opens an item in the graph page's viewer: the active pane is reused, `newPane` adds one (max 3). Also called by the replayer sidebar's rows. */
export function openGraphItem(ref: GraphItemRef, opts: { newPane?: boolean } = {}): void {
  const d = { kind: ref.kind, id: ref.id, ...(ref.title ? { title: ref.title } : {}) };
  if (opts.newPane) openViewInNewPane(HOST_WOLF, HOST_ID, d);
  else openView(HOST_WOLF, HOST_ID, d);
}
