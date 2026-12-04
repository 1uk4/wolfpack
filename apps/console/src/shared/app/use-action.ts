"use client";
// @deprecated Kept only for shell/needs-you-bell.tsx. TODO: delete once shell/needs-you-bell.tsx uses the needs-you hooks (shared/query/needs-you-hooks.ts, F17e).
// No other file may import it (tests/shared/data-layer-guard.test.ts).
import { useCallback, useEffect, useRef, useState } from "react";
import { refusalText } from "./refusal";

/** Errors that mean the view was out of date: `after` reloads it so the next try starts from what the hub has. */
const STALE_CODES = new Set(["precondition_failed", "conflict"]);

/**
 * Runs a write and shows the hub's answer: a short note on success, the refusal in plain words on failure. Then `after` refreshes the view
 * (also after a stale-state refusal). `fn` may throw at once: that is a failure like any other and `busy` always clears.
 */
export function useAction(after: () => void): { busy: boolean; notice: { ok: boolean; text: string } | null; run: (okText: string, fn: () => Promise<unknown>) => void } {
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
	const live = useRef(true);
	useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
	const run = useCallback((okText: string, fn: () => Promise<unknown>) => {
		setBusy(true);
		setNotice(null);
		Promise.resolve().then(fn).then(
			() => { if (live.current) setNotice({ ok: true, text: okText }); after(); },
			(e) => {
				if (live.current) setNotice({ ok: false, text: refusalText(e) });
				if (STALE_CODES.has((e as { code?: string } | null)?.code ?? "")) after();
			},
		).finally(() => { if (live.current) setBusy(false); });
	}, [after]);
	return { busy, notice, run };
}
