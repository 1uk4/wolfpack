"use client";
import type { GraphRenderSettings } from "../model/render-settings";

type Change = (update: (cur: GraphRenderSettings) => GraphRenderSettings) => void;

/** The simple map switches: dependency arrows, private view, the work layer and what the regions group by. Shared by the gear popover and the Settings section. */
export function GraphSettingsPanel({ settings, changeSettings }: { settings: GraphRenderSettings; changeSettings: Change }) {
	const row = "flex min-h-11 items-center justify-between gap-4 text-sm text-foreground";
	return (
		<div className="flex flex-col divide-y divide-border">
			<label className={row}>
				Dependency arrows
				<input type="checkbox" checked={settings.depArrows} onChange={() => changeSettings((c) => ({ ...c, depArrows: !c.depArrows }))} />
			</label>
			<label className={row}>
				Private view
				<input type="checkbox" checked={settings.privateView} onChange={() => changeSettings((c) => ({ ...c, privateView: !c.privateView }))} />
			</label>
			<label className={row}>
				Work items
				<input type="checkbox" checked={settings.layers.work} onChange={() => changeSettings((c) => ({ ...c, layers: { ...c.layers, work: !c.layers.work } }))} />
			</label>
			<label className={row}>
				Group regions by
				<select
					className="rounded-md border border-border bg-background px-2 py-1"
					value={settings.groupBy}
					onChange={(e) => changeSettings((c) => ({ ...c, groupBy: e.target.value === "section" ? "section" : "domain" }))}
				>
					<option value="domain">Domain</option>
					<option value="section">Section</option>
				</select>
			</label>
		</div>
	);
}
