"use client";

// TEMP factory tuning: remove after values are chosen (work-wolfpack-YP16nuz)
// Temporary live knobs for the Factory's weight in the layout. In memory plus their own localStorage key, never the saved graph settings.
import { useSyncExternalStore } from "react";
import { Section } from "../../../shared/ui/layout";
import { Switch } from "../../../shared/ui/controls";
import { FACTORY_TUNING_DEFAULT, getFactoryTuning, resetFactoryTuning, setFactoryTuning, subscribeFactoryTuning, type FactoryTuning } from "../model/factory-tuning";
import { SettingSlider } from "./GraphSimpleControls";

const ROWS: Array<{ key: Exclude<keyof FactoryTuning, "perChild">; label: string; min: number; max: number; step: number }> = [
	{ key: "weight", label: "Factory weight (× median section)", min: 0.1, max: 5, step: 0.1 },
	{ key: "workLen", label: "Factory → Work Items length ×", min: 0.2, max: 3, step: 0.05 },
	{ key: "wsLen", label: "Factory → Workspace length ×", min: 0.2, max: 3, step: 0.05 },
	{ key: "apart", label: "Children apart-force", min: 0, max: 5, step: 0.1 },
	{ key: "charge", label: "Factory charge ×", min: 0, max: 5, step: 0.1 },
	{ key: "interact", label: "Work Items ↔ Workspace push ×", min: 0, max: 3, step: 0.05 },
];

export function FactoryTuningControls() {
	const t = useSyncExternalStore(subscribeFactoryTuning, getFactoryTuning, () => FACTORY_TUNING_DEFAULT);
	return (
		<Section card title="Factory tuning (temporary)">
			{ROWS.map((r) => (
				<SettingSlider key={r.key} label={r.label} min={r.min} max={r.max} step={r.step} value={t[r.key]} display={t[r.key].toFixed(2)} onChange={(v) => setFactoryTuning({ [r.key]: v })} />
			))}
			<Switch dense label="Apart gap per child" checked={t.perChild} onCheckedChange={(on) => setFactoryTuning({ perChild: on })} />
			<button type="button" onClick={resetFactoryTuning} className="mt-1 min-h-11 w-full rounded-[8px] border border-border/60 bg-background/70 px-2 text-xs text-foreground md:min-h-7">Reset</button>
		</Section>
	);
}
