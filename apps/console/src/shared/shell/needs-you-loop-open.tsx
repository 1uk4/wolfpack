"use client";
// Where a loop entry in Needs you leads: the run's thread, else the Loops page (its detail is picked there; it has no address of its own).
import { useState, type ReactNode } from "react";
import type { NeedsYouItem } from "@wolfpack/protocol";
import { Button } from "../ui/page";
import { useFrameThreadExists } from "./frame-data";
import { goTo } from "./route-seam";
import { openRunInChat } from "../chat-bar/run/run-open";

const LOOPS_PAGE = "#/loops";

export const loopHref = (item: NeedsYouItem): string => (item.threadId ? `#/threads?id=${encodeURIComponent(item.threadId)}` : LOOPS_PAGE);

/** Opens the run's thread and moves the chat to it; a run without one, or a 404, leads to the Loops page. Other failures stay put. */
export function useOpenLoopRun(item: NeedsYouItem, onFailed: (failed: boolean) => void): { busy: boolean; go: () => void } {
  const threadExists = useFrameThreadExists();
  const [busy, setBusy] = useState(false);
  const run = async (): Promise<void> => {
    setBusy(true);
    onFailed(false);
    try {
      const exists = item.threadId ? await threadExists(item.threadId) : false;
      if (exists) openRunInChat(item.threadId!);
      goTo(exists ? loopHref(item) : LOOPS_PAGE);
    } catch {
      onFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return { busy, go: () => void run() };
}

export function OpenLoopThread({ item, open }: { item: NeedsYouItem; open: ReturnType<typeof useOpenLoopRun> }): ReactNode {
  return (
    <Button label={`Open thread ${item.headline}`} busy={open.busy} onClick={open.go}>
      Open thread
    </Button>
  );
}
