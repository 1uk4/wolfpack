"use client";

/** The pending cards the chat bar's context tree shows, read from the hub's needs-you list. */
import { useMemo } from "react";
import { threadPaneRoute } from "./chat-bar-io";
import { useFrameNeedsYou } from "../shell/frame-data";
import type { NeedsYouItem } from "../thread/needs-you";

export function useNeedsYouTotal(): number | undefined {
  const { load } = useFrameNeedsYou();
  return load.status === "ready" ? load.data.counts.total : undefined;
}

/** The pending cards, read from the hub's needs-you list (it refreshes on the needs-you topic, no polling) and shaped as the den model wants them. Only while `enabled`. */
export function useNeedsYouItems(enabled: boolean): NeedsYouItem[] {
  const { load } = useFrameNeedsYou();
  return useMemo(() => {
    if (!enabled || load.status !== "ready") return [];
    const out: NeedsYouItem[] = [];
    for (const i of load.data.items) {
      if (i.kind !== "card" || !i.wolf || !i.threadId || !i.callId || !i.card) continue;
      const host = i.hostThreadId ?? i.threadId;
      out.push({
        wolf: i.wolf,
        threadId: i.threadId,
        threadTitle: i.threadTitle ?? "",
        ...(i.hostTitle ? { hostTitle: i.hostTitle } : {}),
        slug: i.threadId.slice(i.threadId.indexOf("/") + 1),
        href: threadPaneRoute(host),
        callId: i.callId,
        card: i.card as NeedsYouItem["card"],
        raisedAt: i.raisedAt,
        ...(i.heldAnswer ? { heldAnswer: i.heldAnswer as NeedsYouItem["heldAnswer"] } : {}),
      });
    }
    return out;
  }, [enabled, load]);
}
