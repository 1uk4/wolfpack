"use client";

// TEMP factory tuning: remove after values are chosen (work-wolfpack-YP16nuz)
// Temporary live knobs for the Factory's weight in the layout. In memory plus their own localStorage key, never the saved graph settings.
import { useEffect, useState, useSyncExternalStore } from "react";
import { type FactoryDistances } from "../model/factory-readout";
import { Section } from "../../../shared/ui/layout";
import { Switch } from "../../../shared/ui/controls";
import { FACTORY_TUNING_DEFAULT, getFactoryTuning, readFactoryReadout, resetFactoryTuning, setFactoryTuningFocus, setFactoryTuning, subscribeFactoryTuning, type FactoryTuning } from "../model/factory-tuning";
import { SettingSlider } from "./GraphSimpleControls";

const ROWS: Array<{ key: Exclude<keyof FactoryTuning, "perChild">; label: string; hint: string; min: number; max: number; step: number }> = [
	{ key: "weight", label: "Factory weight (× median section)", hint: "how heavy the Factory is against a section", min: 0.1, max: 5, step: 0.1 },
	{ key: "workLen", label: "Factory → Work Items length ×", hint: "how far Work Items sits from Factory", min: 0.2, max: 3, step: 0.05 },
	{ key: "wsLen", label: "Factory → Workspace length ×", hint: "how far Workspace sits from Factory", min: 0.2, max: 3, step: 0.05 },
	{ key: "apart", label: "Children apart-force", hint: "how hard Work Items and Workspace push apart", min: 0, max: 5, step: 0.1 },
	{ key: "charge", label: "Factory charge ×", hint: "how strongly Factory shoves other nodes", min: 0, max: 5, step: 0.1 },
	{ key: "interact", label: "Work Items ↔ Workspace push ×", hint: "how hard the Work Items tree pushes things away", min: 0, max: 3, step: 0.05 },
];

const fmt = (v: number | null) => (v === null ? "–" : Math.round(v).toString());

function Readout() {
	const [d, setD] = useState<FactoryDistances | null>(null);
	useEffect(() => {
		const id = setInterval(() => setD(readFactoryReadout<FactoryDistances>()), 250);
		return () => clearInterval(id);
	}, []);
	if (!d) return null;
	return (
		<div className="grid grid-cols-2 gap-x-3 text-[11px] tabular-nums text-muted-foreground">
			<span>→ Work Items {fmt(d.work)}</span><span>→ Workspace {fmt(d.workspace)}</span>
			<span>→ domain {fmt(d.domain)}</span><span>section → domain (median) {fmt(d.sectionMedian)}</span>
		</div>
	);
}

export function FactoryTuningControls() {
	const t = useSyncExternalStore(subscribeFactoryTuning, getFactoryTuning, () => FACTORY_TUNING_DEFAULT);
	return (
		<Section card title="Factory tuning (temporary)">
			<div onPointerEnter={() => setFactoryTuningFocus(true)} onPointerLeave={() => setFactoryTuningFocus(false)} onPointerDown={() => setFactoryTuningFocus(true)} className="flex flex-col gap-1">
				{ROWS.map((r) => (
					<div key={r.key}>
						<SettingSlider label={r.label} min={r.min} max={r.max} step={r.step} value={t[r.key]} display={t[r.key].toFixed(2)} onChange={(v) => setFactoryTuning({ [r.key]: v })} />
						<p className="px-1 text-[11px] leading-tight text-muted-foreground">{r.hint}</p>
					</div>
				))}
			</div>
			<Readout />
			<Switch dense label="Apart gap per child" checked={t.perChild} onCheckedChange={(on) => setFactoryTuning({ perChild: on })} />
			<button type="button" onClick={resetFactoryTuning} className="mt-1 min-h-11 w-full rounded-[8px] border border-border/60 bg-background/70 px-2 text-xs text-foreground md:min-h-7">Reset</button>
		</Section>
	);
}
