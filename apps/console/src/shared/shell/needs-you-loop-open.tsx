"use client";
// Where a loop entry in Needs you leads: the run's thread, else the Loops page (its detail is picked there; it has no address of its own).
import { useState, type ReactNode } from "react";
import type { NeedsYouItem } from "@wolfpack/protocol";
import { Button } from "../ui/page";
import { useFrameThreadExists } from "./frame-data";
import { goTo } from "./route-seam";

const LOOPS_PAGE = "#/loops";

export const loopHref = (item: NeedsYouItem): string => (item.threadId ? `#/threads?id=${encodeURIComponent(item.threadId)}` : LOOPS_PAGE);

/** Open thread: goes to the run's thread, or to the Loops page when the run has none or the thread was removed (404). Any other failure of the check stays on the page and is reported through `onFailed`, so the row can say so on its own line. */
export function OpenLoopThread({ item, onFailed }: { item: NeedsYouItem; onFailed: (failed: boolean) => void }): ReactNode {
  const threadExists = useFrameThreadExists();
  const [busy, setBusy] = useState(false);
  const go = async (): Promise<void> => {
    setBusy(true);
    onFailed(false);
    try {
      const exists = item.threadId ? await threadExists(item.threadId) : false;
      goTo(exists ? loopHref(item) : LOOPS_PAGE);
    } catch {
      onFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button label={`Open thread ${item.headline}`} busy={busy} onClick={() => void go()}>
      Open thread
    </Button>
  );
}
