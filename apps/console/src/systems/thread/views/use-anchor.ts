"use client";
import { useEffect, useState } from "react";
import { anchorFromRouteHash, messageAnchorId, revealMessage } from "../model/anchors";
import type { ThreadSession } from "../model/session";

const FLASH_MS = 1800;
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Follows the `at=message-<id>` of the address (`hash`, the router's): once the thread is loaded it pages earlier until the message is there (up to a
 * cap), scrolls to it and flashes it. A message that never turns up gives a quiet notice, not an error.
 */
export function useAnchor(session: ThreadSession, loaded: boolean, hash: string): { flashId: string | null; notice: string | null } {
  const [flashId, setFlashId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const id = anchorFromRouteHash(hash);
    setNotice(null);
    if (!id || !loaded) return;
    let stale = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      const result = await revealMessage(id, {
        has: (m) => session.getSnapshot().messages.some((x) => x.id === m),
        hasMore: () => session.getSnapshot().hasMore,
        loadEarlier: async () => {
          // A page the reader's own scroll started is on its way: wait for it instead of counting it as empty.
          if (session.getSnapshot().loadingEarlier) {
            await wait(100);
            return 1;
          }
          return session.loadEarlier();
        },
      });
      if (stale) return;
      if (result === "missing") {
        setNotice("That message is no longer in this thread.");
        return;
      }
      await new Promise((r) => requestAnimationFrame(r));
      if (stale) return;
      document.getElementById(messageAnchorId(id))?.scrollIntoView?.({ block: "center" });
      setFlashId(id);
      timer = setTimeout(() => setFlashId(null), FLASH_MS);
    })();
    return () => {
      stale = true;
      if (timer) clearTimeout(timer);
    };
  }, [session, loaded, hash]);

  return { flashId, notice };
}
