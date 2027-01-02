import { THREAD_COMPACTION_PART, type ViewMessage } from "../view-types";

export type FreshStartState = { state: "writing" | "broken" } | { state: "ready"; pressId: string; page: string; movedOn: boolean; notes: boolean };

const textOf = (m: ViewMessage): string =>
  m.parts
    .filter((p) => p.type === "text")
    .map((p) => p.text ?? "")
    .join("\n");

export const freshStartPressId = (m: ViewMessage): string | undefined =>
  m.role === "user" ? /\[fresh-start id=([A-Za-z0-9-]{1,64})\]\s*$/.exec(textOf(m))?.[1] : undefined;

export const withoutPageMarkers = (text: string): string => text.replace(/^=== (?:END )?PAGE [0-9a-f]{8}-[0-9a-f-]*(?: =*)?[ \t]*$/gm, "");

const cleared = (m: ViewMessage): boolean =>
  m.parts.some((p) => p.type === THREAD_COMPACTION_PART && (p.data as { reason?: string } | undefined)?.reason === "fresh-start");

export function freshStartState(messages: readonly ViewMessage[], busy: boolean): FreshStartState | null {
  const at = messages.findLastIndex((m) => cleared(m) || freshStartPressId(m) !== undefined);
  const pressId = at < 0 ? undefined : freshStartPressId(messages[at]!);
  if (pressId === undefined) return null;
  const block = new RegExp(`^=== PAGE ${pressId} ===[ \\t]*\\n([\\s\\S]*?)\\n?^=== END PAGE ${pressId} ===[ \\t]*$`, "gm");
  const after = messages.slice(at + 1);
  let reply = "";
  let found: { page: string; at: number; steered: boolean } | undefined;
  for (const [i, m] of after.entries()) {
    if (m.role !== "assistant") continue;
    reply += `${textOf(m)}\n`;
    const page = [...reply.matchAll(block)].at(-1)?.[1];
    if (page === undefined) continue;
    found = { page, at: i, steered: !found && after.slice(0, i).some((x) => x.role === "user") };
    reply = "";
  }
  if (found)
    return {
      state: "ready",
      pressId,
      page: found.page,
      movedOn: found.steered || found.at < after.length - 1,
      notes: after.some((x) =>
        x.parts.some((p) => p.type === "tool-write" && p.state === "output-available" && JSON.stringify(p.input).includes(`.${pressId}.new.md`)),
      ),
    };
  if (busy) return { state: "writing" };
  return after.some((m) => m.role === "user") ? null : { state: "broken" };
}
