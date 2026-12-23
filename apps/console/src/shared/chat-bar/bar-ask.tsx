"use client";
// The paged ask sheet in the bar (TH-14.91): the views the enabled systems put in "chatbar.ask" (the Thread system's AskSheet). The bar never imports the contributor.
import { useContext, type ReactNode } from "react";
import { RuntimeContext } from "../app/app";
import { useSlotViews } from "../slots";

function Views({ wolf, threadId }: { wolf: string; threadId: string }): ReactNode {
  const rt = useContext(RuntimeContext)!;
  const views = useSlotViews(rt.client.prefs, "chatbar.ask");
  return (
    <>
      {views.map((V, i) => (
        <V key={i} wolf={wolf} threadId={threadId} />
      ))}
    </>
  );
}

/** Without an app runtime (a bare render) there is no sheet. */
export function BarAsk({ wolf, threadId }: { wolf: string; threadId: string }): ReactNode {
  return useContext(RuntimeContext)?.client?.prefs ? <Views wolf={wolf} threadId={threadId} /> : null;
}
