import { parseObjectData } from "@wolfpack/protocol/objects";
import type { ChecklistData, DecisionData, GraphData, ViewData } from "@wolfpack/protocol/objects";
import type { ViewMessage } from "./view-types";

export type PinData =
  | { type: "checklist"; data: ChecklistData }
  | { type: "decision"; data: DecisionData }
  | { type: "graph"; data: GraphData }
  | { type: "view"; data: ViewData };

export type Pin = PinData & { objectId: string; rev: number; pinRev: number };

export type ObjectBlock = Pin & { pinned?: boolean; recency: number };

/** Every object in the transcript at its highest rev, with its pin state and recency (oldest first); data that does not fit its type is skipped. The pin store reads these. */
export function objectBlocks(messages: readonly ViewMessage[]): ObjectBlock[] {
  const byId = new Map<string, ObjectBlock>();
  let order = 0;
  for (const m of messages) {
    for (const p of m.parts) {
      if (p.type !== "object" || typeof p.objectId !== "string" || typeof p.objectType !== "string") continue;
      order++;
      const rev = typeof p.rev === "number" ? p.rev : 1;
      const prev = byId.get(p.objectId);
      if (prev && prev.rev > rev) continue;
      const data = parseObjectData(p.objectType, p.data);
      if (data === undefined) continue;
      byId.set(p.objectId, {
        objectId: p.objectId,
        rev,
        pinRev: typeof p.pinRev === "number" ? p.pinRev : 0,
        type: p.objectType,
        data,
        ...(typeof p.pinned === "boolean" ? { pinned: p.pinned } : {}),
        recency: typeof p.recency === "number" ? p.recency : order,
      } as ObjectBlock);
    }
  }
  return [...byId.values()].sort((a, b) => a.recency - b.recency);
}
