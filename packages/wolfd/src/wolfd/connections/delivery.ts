import type { EngineConversation } from "@wolfpack/engine/turn";
import { checkDelivered, createDeliveryRecord, describeSchema, type DeliveryRecord, type ListedTool } from "@wolfpack/gateway";

const SCHEMA_MAX_BYTES = 30_000;

export interface Scope {
  conversationId: number;
  compactions: number;
}

export function createConversationDelivery() {
  const held = new Map<number, { compactions: number; record: DeliveryRecord }>();
  const recordOf = ({ conversationId, compactions }: Scope): DeliveryRecord => {
    const known = held.get(conversationId);
    if (known?.compactions === compactions) return known.record;
    const record = createDeliveryRecord();
    if (!known || known.compactions < compactions) held.set(conversationId, { compactions, record });
    return record;
  };
  return {
    describe(scope: Scope, connection: string, tool: ListedTool, part: string | undefined) {
      const out = describeSchema(tool.definition, {
        path: part,
        maxBytes: SCHEMA_MAX_BYTES,
      });
      if (!out.ok) return { ok: false as const, text: out.text };
      return {
        ok: true as const,
        text: out.text,
        descriptionCut: !part && !out.delivered.full.includes("description"),
        delivered: () => recordOf(scope).add(connection, tool.name, tool.definition, out.delivered),
      };
    },
    check: (scope: Scope, connection: string, tool: ListedTool, args: unknown) =>
      checkDelivered(recordOf(scope).delivered(connection, tool.name, tool.definition), tool.definition, args),
  };
}

/** The number a changed context is told by: compactions plus fresh starts; undefined while one is being compacted. */
export async function contextDrops(conv: EngineConversation | undefined): Promise<number | undefined> {
  const stats = await conv?.contextStats();
  return stats && !stats.compacting ? stats.compactions.count + stats.resets : undefined;
}
