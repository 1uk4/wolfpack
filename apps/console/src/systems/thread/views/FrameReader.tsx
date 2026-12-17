"use client";
// Legacy frame renderer, ported: the wolf's HTML file is read through the hub (GET /v1/wolves/:name/frame-file) and shown in a sandboxed
// iframe. `allow-scripts` only: no allow-same-origin, so the page cannot reach the console's storage or tokens. A new rev refetches.
import { useEffect, useState, type ReactNode } from "react";

export interface FrameReaderProps { path: string; rev?: number | undefined; read: (path: string) => Promise<Blob> }

const MESSAGES: Record<string, string> = {
	not_found: "This frame no longer exists.",
	host_outdated: "This host cannot serve frames: update the wolf's machine.",
	too_large: "This frame is too large to show.",
};
const messageOf = (e: unknown): string => MESSAGES[(e as { code?: string } | null)?.code ?? ""] ?? "The frame could not be loaded.";

export function FrameReader({ path, rev, read }: FrameReaderProps): ReactNode {
	const [state, setState] = useState<{ html: string } | { error: string } | null>(null);
	useEffect(() => {
		let live = true;
		setState(null);
		read(path).then((b) => b.text()).then(
			(html) => { if (live) setState({ html }); },
			(e: unknown) => { if (live) setState({ error: messageOf(e) }); },
		);
		return () => { live = false; };
	}, [path, rev, read]);
	if (!state) return <p data-testid="frame-loading" className="p-4 text-muted-foreground">Loading frame…</p>;
	if ("error" in state) return <p data-testid="frame-error" role="alert" className="p-4 text-muted-foreground">{state.error}</p>;
	return <iframe data-testid="frame-iframe" title={path} sandbox="allow-scripts" srcDoc={state.html} className="size-full min-h-[60vh] border-0 bg-white" />;
}
