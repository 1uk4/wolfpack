import type { EngineConversation, EngineWatch } from "@wolfpack/engine/turn";
import { MAX_PAGE_LIMIT, type pageRange, type ThreadDetail, type ThreadMessage } from "@wolfpack/protocol";
import { olderCardEntries } from "../../cards/cards.js";
import { messagesFromEntries } from "../messages.js";

const RECENT_ENTRIES = 2000;

export const watchWindow = (isChild: boolean) => ({ recent: isChild ? Infinity : RECENT_ENTRIES, keepOlder: olderCardEntries });

export const recentMessages = ({ entries, older }: EngineWatch["snapshot"]): ThreadMessage[] => messagesFromEntries(entries).slice(older ? 1 : 0);

export const pageInfo = (page: ReturnType<typeof pageRange>, hasOlder: boolean): Pick<ThreadDetail, "hasMore" | "cursor"> => ({
  hasMore: page.hasMore || (hasOlder && page.start === 0 && page.end > 0),
  ...(page.cursor ? { cursor: page.cursor } : {}),
});

const entryId = (messageId: string | undefined): number | undefined => {
  const n = /^entry-(\d+)$/.exec(messageId ?? "")?.[1];
  return n === undefined ? undefined : Number(n);
};

async function readOlder(conv: EngineConversation, before: number, want: number): Promise<{ messages: ThreadMessage[]; more: boolean }> {
  for (let count = Math.max(200, want * 8); ; count *= 2) {
    const { entries, more } = await conv.recentEntries!(before, count);
    // The first message of a partial read lacks what precedes it: it is left for the next page.
    const found = messagesFromEntries(entries)
      .slice(more ? 1 : 0)
      .filter((m) => entryId(m.id)! < before);
    if (found.length < want && more) continue;
    const messages = found.slice(-want);
    // A partial read cannot count revisions or see a later unpin: lowest rev, so that a showing in memory wins.
    for (const o of messages.flatMap((m) => m.objects ?? [])) {
      Object.assign(o, { rev: 1, seq: 1 });
      delete o.pinned;
      delete o.pinRev;
    }
    return { messages, more: more || found.length > want };
  }
}

export async function olderDetail(
  detail: ThreadDetail,
  conv: EngineConversation,
  held: readonly ThreadMessage[],
  { limit, before }: { limit: number; before: string },
  present: (messages: ThreadMessage[]) => ThreadMessage[],
): Promise<ThreadDetail> {
  const at = held.findIndex((m) => m.id === before);
  const kept = Math.max(at, 0);
  const want = Math.min(limit, MAX_PAGE_LIMIT) - kept;
  const first = entryId(held[0]?.id);
  const anchor = at >= 0 ? first : entryId(before);
  if (want <= 0 || !conv.recentEntries || first === undefined || anchor === undefined || (at < 0 && anchor >= first)) return detail;
  const older = await readOlder(conv, anchor, want);
  const messages = present([...older.messages, ...held.slice(0, kept)]);
  return { ...detail, messages, hasMore: older.more, ...(messages[0] ? { cursor: messages[0].id } : {}) };
}
