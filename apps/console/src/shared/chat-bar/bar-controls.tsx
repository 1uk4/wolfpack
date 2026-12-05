"use client";
// The per-thread controls beside the bar's field (model tier, Auto-ship): the views the enabled systems put in "chatbar.controls" (the Thread system's
// ComposerControls). The bar never imports the contributor.
import { useContext, type ReactNode } from "react";
import { RuntimeContext } from "../app/app";
import { useSlotViews } from "../slots";

function Views({ wolf, threadId }: { wolf: string; threadId: string }): ReactNode {
	const rt = useContext(RuntimeContext)!;
	const views = useSlotViews(rt.client.prefs, "chatbar.controls");
	return <>{views.map((V, i) => <V key={i} wolf={wolf} threadId={threadId} />)}</>;
}

/** Without an app runtime (a bare render) there are no controls. */
export function BarControls({ wolf, threadId }: { wolf: string; threadId: string }): ReactNode {
	return useContext(RuntimeContext)?.client?.prefs ? <Views wolf={wolf} threadId={threadId} /> : null;
}
