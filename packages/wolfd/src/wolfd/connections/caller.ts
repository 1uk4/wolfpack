import type { ConversationReads } from "@wolfpack/engine/extension";
import { loadThreads } from "../threads/threads.js";

export interface CallerInput {
  den: string;
  homeConversationId: string | undefined;
  conversationId: number;
  conversation: ConversationReads | undefined;
  onError: (e: unknown) => void;
}

export async function isOwnerConversation({ den, homeConversationId, conversationId, conversation, onError }: CallerInput): Promise<boolean> {
  const own = await conversation?.classify();
  let id = conversationId;
  if (own?.kind === "task") {
    id = own.ownerConversationId;
    if ((await conversation?.classifyOther?.(id))?.kind !== "root") return false;
  } else if (own?.kind !== "root") return false;
  const records = loadThreads(den, onError).filter((t) => t.conversationId === String(id));
  if (records.length === 0) return homeConversationId === String(id);
  return records.every((t) => t.kind === "feature");
}
