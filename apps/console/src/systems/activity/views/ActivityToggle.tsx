"use client";

/** The graph toolbar's Activity button (graph.toolbar slot): opens and closes the panel; a small badge counts lines that arrived while it was closed. */
import { useEffect, useSyncExternalStore } from "react";
import { ActivityIcon } from "lucide-react";
import type { SlotProps } from "../../../shared/manifest";
import { panelStore } from "../api/panel-store";

export function ActivityToggle({ host }: SlotProps["graph.toolbar"]) {
	const store = panelStore();
	const { open, unseen, ready } = useSyncExternalStore(store.subscribe, store.get, store.get);
	// Reads the remembered state after mount (the panel does too; init is idempotent for the toggle: it only fills the store).
	useEffect(() => { if (!store.get().ready) store.init(); }, [store]);
	if (!host.settings.live.enabled || !ready) return null;
	const badge = unseen > 99 ? "99+" : String(unseen);
	return (
		<button
			type="button"
			onClick={() => store.toggle()}
			aria-label={unseen > 0 && !open ? `Activity, ${unseen} new` : "Activity"}
			aria-pressed={open}
			title="Activity"
			className="relative flex size-11 items-center justify-center rounded-xl border border-border bg-card/85 text-muted-foreground shadow-lg backdrop-blur hover:text-foreground aria-pressed:text-foreground"
		>
			<ActivityIcon className="size-4" aria-hidden />
			{unseen > 0 && !open && (
				<span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-medium leading-none tabular-nums text-primary-foreground">{badge}</span>
			)}
		</button>
	);
}
