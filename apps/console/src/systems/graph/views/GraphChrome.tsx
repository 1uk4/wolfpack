"use client";
import { useState, type ReactNode } from "react";
import { Home, Search, Settings } from "lucide-react";
import type { GraphRenderSettings } from "../model/render-settings";
import { GraphSettingsPanel } from "./GraphSettingsPanel";

export interface GraphChromeProps {
	settings: GraphRenderSettings;
	changeSettings: (update: (cur: GraphRenderSettings) => GraphRenderSettings) => void;
	isEmpty: boolean;
	query: string;
	onQuery: (q: string) => void;
	/** True when a non-empty query matches no node. */
	noMatch: boolean;
	onHome: () => void;
	/** Buttons other systems contribute (the graph.toolbar slot), shown before the settings gear. */
	toolbar?: ReactNode;
}

const BTN = "flex size-11 items-center justify-center rounded-xl border border-border bg-card/85 text-muted-foreground shadow-lg backdrop-blur hover:text-foreground";

/** The row on top of the map. An empty graph has nothing to search, so it keeps only the gear (the settings are how an empty view gets un-emptied). */
export function GraphChrome({ settings, changeSettings, isEmpty, query, onQuery, noMatch, onHome, toolbar }: GraphChromeProps) {
	const [open, setOpen] = useState(false);
	return (
		<div className="pointer-events-none absolute inset-x-2 top-2 z-10 flex flex-col items-end gap-2">
			<div className="pointer-events-auto flex min-w-0 items-start gap-2">
				{!isEmpty && (
					<div className="w-56 min-w-0 shrink rounded-xl border border-border bg-card/85 px-2 py-1 shadow-lg backdrop-blur">
						<label className="flex items-center gap-2">
							<Search className="size-4 shrink-0 text-muted-foreground" />
							<input
								type="search"
								value={query}
								onChange={(e) => onQuery(e.target.value)}
								placeholder="Search the map"
								aria-label="Search the map"
								className="min-h-9 w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
							/>
						</label>
						{noMatch && <p className="pt-1 text-xs text-muted-foreground">No matching nodes.</p>}
					</div>
				)}
				{!isEmpty && (
					<button type="button" aria-label="Fit graph in view" onClick={onHome} className={BTN}>
						<Home className="size-4" />
					</button>
				)}
				{toolbar}
				<button type="button" aria-label="Graph settings" aria-expanded={open} onClick={() => setOpen((o) => !o)} className={BTN}>
					<Settings className="size-4" />
				</button>
			</div>
			{open && (
				<div className="pointer-events-auto w-72 max-w-full rounded-xl border border-border bg-card px-4 py-2 shadow-lg">
					<GraphSettingsPanel settings={settings} changeSettings={changeSettings} />
				</div>
			)}
		</div>
	);
}
