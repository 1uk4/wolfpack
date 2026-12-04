"use client";
import type { ReactNode } from "react";
import { StateBlock } from "../ui/page";
import { AsOf } from "./connection-banner";
import type { Load } from "./use-load";

/** Draws a Load<T>: loading and error states (with Retry), an "as of" line over a saved copy, and `children(data)` when there is data. */
export function LoadView<T>({ load, loadingText, onRetry, idleText, children }: { load: Load<T>; loadingText: string; onRetry: () => void; idleText?: string; children: (data: T) => ReactNode }): ReactNode {
	if (load.status === "idle") return idleText ? <StateBlock kind="empty" text={idleText} /> : null;
	if (load.status === "loading") return <StateBlock kind="loading" text={loadingText} />;
	if (load.status === "error") return <StateBlock kind="error" text={load.message} onRetry={onRetry} />;
	return (
		<>
			{load.asOf ? <div className="px-4 pt-2 text-xs text-neutral-500"><AsOf asOf={load.asOf} /></div> : null}
			{children(load.data)}
		</>
	);
}
