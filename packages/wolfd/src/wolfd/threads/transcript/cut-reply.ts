import type { ThreadMessage } from "@wolfpack/protocol";
import type { EngineEvent } from "@wolfpack/engine/turn";

type Entry = Extract<EngineEvent, { type: "message_end" }>["entry"];

export function blocksOf(entry: Entry): Array<{ type: string; text?: string; id?: string; name?: string; arguments?: unknown }> {
  const msg = entry.model?.[0] as { content?: unknown } | undefined;
  return Array.isArray(msg?.content) ? (msg!.content as never) : [];
}

const unansweredCut = new WeakMap<ThreadMessage[], { text: string; tools: number; added: boolean }>();

export function markCut(list: ThreadMessage[], target: ThreadMessage, added: boolean): void {
  unansweredCut.set(list, { text: target.text, tools: target.tools?.length ?? 0, added });
}

export function withoutCut(list: ThreadMessage[]): ThreadMessage[] {
  const cut = unansweredCut.get(list);
  if (!cut) return list;
  const rest = list.slice(0, -1);
  const last = list.at(-1)!;
  return cut.added ? rest : [...rest, { ...last, text: cut.text, ...(last.tools ? { tools: last.tools.slice(0, cut.tools) } : {}) }];
}

function dropCut(list: ThreadMessage[]): boolean {
  if (!unansweredCut.has(list)) return false;
  const kept = withoutCut(list);
  unansweredCut.delete(list);
  list.splice(0, list.length, ...kept);
  return true;
}

function startsReply(ev: EngineEvent): boolean {
  if (ev.type === "message_update") return true;
  if (ev.type === "message_start") return ev.message.role === "assistant" && ev.message.content.length > 0;
  if (ev.type !== "message_end" || ev.entry.kind !== "pi.assistant") return false;
  const msg = ev.entry.model?.[0] as { stopReason?: string; provider?: string } | undefined;
  return msg?.stopReason !== "aborted" && msg?.provider !== "wolfpack" && blocksOf(ev.entry).length > 0;
}

export const replacesCut = (list: ThreadMessage[], ev: EngineEvent): boolean => startsReply(ev) && dropCut(list);

export function turnText(list: readonly ThreadMessage[]): string {
  const last = list.at(-1);
  return last?.role === "assistant" && !last.compaction ? last.text : "";
}

export function settleCut(list: ThreadMessage[], entry: Entry): void {
  const msg = entry.model?.[0] as { provider?: string } | undefined;
  const reply = entry.kind === "pi.assistant";
  if (reply && blocksOf(entry).length === 0) return;
  if (reply && msg?.provider !== "wolfpack") dropCut(list);
  else unansweredCut.delete(list);
}
