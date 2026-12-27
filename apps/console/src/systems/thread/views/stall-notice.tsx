"use client";
// A calm line under the transcript while a turn runs and nothing arrives, or the link is down.
// Errors (wolfd's "Turn stalled…") are not shown here: thread-page's error banner owns them.
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { stallState } from "../model/stall-state";
import type { ThreadPageCtx } from "./extension-points";

type Part = { type?: string; state?: string; toolCallId?: string; toolName?: string; text?: string; input?: unknown; output?: unknown };
type Msg = { role?: string; parts?: readonly Part[] };

const size = (v: unknown): number => (v === undefined ? 0 : (JSON.stringify(v) ?? "").length);

/** The last tool call still open, only in the newest message and only if it is the assistant's: an older crashed tool part never counts. */
function openTool(messages: readonly Msg[]): { id: string; name: string } | null {
  const last = messages[messages.length - 1];
  if (last?.role !== "assistant") return null;
  const parts = last.parts ?? [];
  for (let k = parts.length - 1; k >= 0; k--) {
    const p = parts[k]!;
    const t = p.type ?? "";
    if ((t.startsWith("tool-") || t === "dynamic-tool") && (p.state === "input-streaming" || p.state === "input-available")) {
      return { id: p.toolCallId ?? t, name: p.toolName ?? t.replace(/^tool-/, "") };
    }
  }
  return null;
}

/** Changes whenever the stream delivered something: message count, the newest message's parts with their states and text, reasoning, tool input and output sizes. */
function contentSignature(messages: readonly Msg[]): string {
  const parts = (messages[messages.length - 1]?.parts ?? [])
    .map((p) => `${p.type}:${p.state ?? ""}:${p.text?.length ?? 0}:${size(p.input)}:${size(p.output)}`)
    .join("|");
  return `${messages.length}#${parts}`;
}

/** `working` is the page's own working flag (the header and dock indicator): the notice never disagrees with it.
 *  Times count from when this page opened, so a page opened mid-turn starts its clock at open, not at the turn start. */
export function StallNotice({ ctx, working, compacting = false }: { ctx: ThreadPageCtx; working: boolean; compacting?: boolean }): ReactNode {
  const { snapshot } = ctx;
  const messages = snapshot.messages as unknown as readonly Msg[];
  const [now, setNow] = useState(() => Date.now());
  const [lastEventAt, setLastEventAt] = useState(() => Date.now());
  const [toolSeen, setToolSeen] = useState<{ id: string; at: number } | null>(null);
  const [connectionSince, setConnectionSince] = useState<number | null>(null);
  // An "event" is a change of content, not a re-render (the 1 s tick re-renders too).
  const sig = useMemo(
    () => `${contentSignature(messages)}#${snapshot.status}#${snapshot.error?.message ?? ""}#${snapshot.cards.length}#${compacting}`,
    [messages, snapshot.status, snapshot.error, snapshot.cards.length, compacting],
  );
  const tool = working ? openTool(messages) : null;
  const toolId = tool?.id ?? null;
  const down = snapshot.connection === "reconnecting" || snapshot.connection === "offline";
  useEffect(() => {
    setLastEventAt(Date.now());
  }, [sig]);
  useEffect(() => {
    setToolSeen(toolId === null ? null : { id: toolId, at: Date.now() });
  }, [toolId]);
  useEffect(() => {
    setConnectionSince(down ? Date.now() : null);
  }, [down]);
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [working]);
  const s = stallState({
    lastEventAt,
    now: working ? now : lastEventAt,
    inflightTool: tool && toolSeen?.id === tool.id ? { name: tool.name, startedAt: toolSeen.at } : null,
    connection: snapshot.connection,
    connectionSince,
    running: working,
    compacting,
  });
  if (s.kind === "none") return null;
  // aria-live off: the text ticks every second and must not be announced each time.
  return (
    <p aria-live="off" data-testid="stall-notice" data-kind={s.kind} className="px-4 py-1 text-xs text-muted-foreground">
      {s.text}
    </p>
  );
}
