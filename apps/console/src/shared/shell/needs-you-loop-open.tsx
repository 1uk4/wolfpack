"use client";
// Where a loop entry in Needs you leads: the run's thread, else the Loops page (its detail is picked there; it has no address of its own).
import { useState, type ReactNode } from "react";
import type { NeedsYouItem } from "@wolfpack/protocol";
import { useRuntime } from "../app/app";
import { Button } from "../ui/page";
import { goTo } from "./route-seam";

const LOOPS_PAGE = "#/loops";

export const loopHref = (item: NeedsYouItem): string => (item.threadId ? `#/threads?id=${encodeURIComponent(item.threadId)}` : LOOPS_PAGE);

/** Open thread: goes to the run's thread, or to the Loops page when the run has none or the thread was removed (404). Any other failure of the check stays on the page and says so. */
export function OpenLoopThread({ item }: { item: NeedsYouItem }): ReactNode {
  const api = useRuntime().client.api;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const go = async (): Promise<void> => {
    setBusy(true);
    setFailed(false);
    try {
      if (item.threadId) {
        try {
          await api.threads.get({ path: { id: item.threadId }, query: { limit: 1 } });
        } catch (e) {
          if ((e as { status?: number } | null)?.status !== 404) {
            setFailed(true);
            return;
          }
          goTo(LOOPS_PAGE);
          return;
        }
      }
      goTo(loopHref(item));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button label={`Open thread ${item.headline}`} busy={busy} onClick={() => void go()}>
        Open thread
      </Button>
      {failed ? (
        <p role="alert" className="basis-full text-xs text-destructive">
          Couldn't check the thread. Try again.
        </p>
      ) : null}
    </>
  );
}
