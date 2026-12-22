"use client";
import { Activity, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { ThreadApi } from "../api";
import { dropRecent, keepCap, touchRecent } from "../model/kept-threads";
import { ThreadPage } from "./ThreadPage";
import { goTo } from "../../../shared/shell/route-seam";

/**
 * The thread page for `id`, plus the last threads left, mounted but hidden (React Activity) so a revisit shows the chat at once
 * instead of re-rendering thousands of rows. A hidden view's effects are unmounted (no listeners, polling, pins, leases); its state stays.
 * Only the visible view gets the hash. A removed or missing thread is dropped from the list.
 */
export function ThreadPageHost({ api, id, hash }: { api: ThreadApi; id: string; hash: string }): ReactNode {
	const [cap] = useState(() => keepCap());
	const [recent, setRecent] = useState<string[]>(() => [id]);
	// Derived state, updated during render: the current thread leads the list.
	const gone = useRef(new Set<string>());
	const kept = [...gone.current].reduce((r, g) => (g === id ? r : dropRecent(r, g)), recent);
	const next = touchRecent(kept, id, cap);
	if (next !== recent) setRecent(next);
	return (
		<>
			{next.map((rid) => (
				<Activity key={rid} mode={rid === id ? "visible" : "hidden"}>
					<ThreadPage
						api={api}
						id={rid}
						hash={rid === id ? hash : ""}
						active={rid === id}
						onRemoved={() => { gone.current.add(rid); goTo("#/threads"); }}
						onMissing={() => gone.current.add(rid)}
					/>
				</Activity>
			))}
		</>
	);
}
