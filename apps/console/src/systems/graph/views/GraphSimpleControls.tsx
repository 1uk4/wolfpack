"use client";

/**
 * The up-front part of the graph settings panel (work-wolfpack-p3u1m0T), in this order:
 *   Show          Group by + Domain on one row, then the Board / Labels / Live switches.
 *   Layout        Spread and Soft regions (value on the right).
 *   Live activity Fade-out, Trails, Intensity, Memory; rendered only while Live is on.
 * The Groups editor and the Advanced section follow as `children`. All state lives in the same GraphRenderSettings the Advanced
 * section edits; the mappings are pure (src/core/graph/simple-settings.ts), so an Advanced edit moves these sliders.
 *
 * Mac-style: translucent controls, hairline borders, switch thumbs on a short spring (a CSS cubic-bezier with overshoot, switched
 * off under prefers-reduced-motion), lucide icons, theme variables only. No tooltips in the panel: they covered the labels, so
 * every control carries its name as a visible label and an aria-label. Phone (below md): rows are at least 44 px high.
 *
 * "Board" is the work layer the graph can toggle: `layers.archivedWork` is Advanced; open work is `layers.work`.
 */

import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { osPrefersReducedMotion, type MotionMode } from "../model/live/motion-mode";
import { labelsOn, setLabels, softRegionsFromTuning, softRegionsToTuning, spreadFromPhysics, spreadToPhysics } from "../model/simple-settings";
import { Blend, Brain, Expand, Ghost, Gauge, Radio, Route } from "lucide-react";
import {
	CLUSTER_LABEL_SIZE_LADDER, EDGE_WIDTH_LADDER, LABEL_SIZE_LADDER, LABEL_ZOOM_LADDER, NODE_SIZE_LADDER,
	DEPTH_BASE_RADIUS_RANGE, DEPTH_SPACING_RANGE, DEPTH_STRENGTH_RANGE,
	fromLadderPosition, fromSliderPosition, labelZoomDisplay, toLadderPosition, toSliderPosition,
	formatLiveSeconds,
	liveSecondsFromPosition,
	liveSecondsToPosition,
	type GraphRenderSettings,
	type GroupBy,
} from "../model/render-settings";

type Change = (update: (cur: GraphRenderSettings) => GraphRenderSettings) => void;
type IconType = ComponentType<{ className?: string }>;

/** A short spring: overshoots a little, 200 ms. Off under prefers-reduced-motion. */
const SPRING = "transition-transform duration-200 ease-[cubic-bezier(0.34,1.56,0.64,1)] motion-reduce:transition-none";

/** One titled card of the panel. */
function Section({ title, Icon, children }: { title: string; Icon?: IconType; children: ReactNode }) {
	return (
		<div data-section={title} className="flex flex-col rounded-[10px] border border-border/60 bg-background/40 px-2.5 py-2">
			<span className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
				{Icon && <Icon className="size-3.5" />}
				{title}
			</span>
			{children}
		</div>
	);
}

/** Compact size display for the log sliders: "2", "1.6", "0.75". */
export function sizeDisplay(v: number): string {
	return `${v >= 1 ? Math.round(v * 10) / 10 : Math.round(v * 100) / 100}`;
}

export function SettingSlider({
	label,
	min,
	max,
	step,
	value,
	display,
	onChange,
	disabled,
}: {
	label: string;
	min: number;
	max: number;
	step: number;
	value: number;
	/** Value display override (e.g. "1.5×" for zoom) — defaults to the raw number. */
	display?: string;
	onChange: (v: number) => void;
	/** Dependency graying (user 2026-09-17): children dim + lock when
	 *  their parent toggle/mode is off — consistently across sections. */
	disabled?: boolean;
}) {
	return (
		<label className={`flex flex-col gap-1${disabled ? " opacity-40" : ""}`}>
			<span className="flex items-center justify-between text-[11px] text-muted-foreground">
				{label}
				<span className="tabular-nums">{display ?? value}</span>
			</span>
			<input
				type="range"
				min={min}
				max={max}
				step={step}
				value={value}
				disabled={disabled}
				onChange={(e) => onChange(Number(e.target.value))}
				className="h-1.5 w-full accent-primary"
			/>
		</label>
	);
}


function SwitchThumb({ checked }: { checked: boolean }) {
	return (
		<span
			aria-hidden
			className={`relative h-[18px] w-[30px] shrink-0 rounded-full ring-1 ring-border/60 transition-colors motion-reduce:transition-none ${
				checked ? "bg-primary" : "bg-muted"
			}`}
		>
			<span
				className={`absolute left-[2px] top-[2px] size-[14px] rounded-full bg-background shadow ${SPRING}`}
				style={{ transform: `translateX(${checked ? 12 : 0}px)` }}
			/>
		</span>
	);
}

/** A switch. `row` = one settings row (label left, switch right) instead of a stacked tile; `Icon` is optional on rows. */
function Switch({
	label,
	Icon,
	checked,
	onChange,
	row = false,
	writes,
}: {
	label: string;
	Icon?: IconType;
	checked: boolean;
	onChange: (on: boolean) => void;
	row?: boolean;
	/** Marks the settings key this switch writes (one control per key). */
	writes?: string;
}) {
	if (row) {
		return (
			<button
				type="button"
				role="switch"
				aria-checked={checked}
				aria-label={label}
				data-writes={writes}
				onClick={() => onChange(!checked)}
				className="flex min-h-11 w-full items-center gap-2 text-left md:min-h-7"
			>
				{Icon && <Icon className={`size-3.5 shrink-0 ${checked ? "text-foreground" : "text-muted-foreground"}`} />}
				<span className="min-w-0 flex-1 text-[11px] leading-tight text-muted-foreground">{label}</span>
				<SwitchThumb checked={checked} />
			</button>
		);
	}
	return (
		<button
			type="button"
			role="switch"
			aria-checked={checked}
			aria-label={label}
			onClick={() => onChange(!checked)}
			className="flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-[10px] border border-border/60 bg-muted/40 px-1 text-[11px] text-muted-foreground hover:bg-accent/60 md:min-h-0 md:py-1.5"
		>
			<span className={`flex items-center gap-1 ${checked ? "text-foreground" : ""}`}>
				{Icon && <Icon className="size-3.5" />}
				{label}
			</span>
			<SwitchThumb checked={checked} />
		</button>
	);
}

/** A 0-100 slider with a fixed-width label on the left and the value on the right. */
function SimpleSlider({ label, Icon, value, onChange }: { label: string; Icon: IconType; value: number; onChange: (n: number) => void }) {
	return (
		<label className="flex min-h-11 items-center gap-2 md:min-h-7">
			<Icon className="size-3.5 shrink-0 text-muted-foreground" />
			<span className="w-[76px] shrink-0 text-[11px] text-muted-foreground">{label}</span>
			<input
				type="range"
				min={0}
				max={100}
				step={1}
				value={Math.round(value)}
				aria-label={label}
				onChange={(e) => onChange(Number(e.target.value))}
				className="h-6 min-w-0 flex-1 accent-primary md:h-1.5"
			/>
			<span className="w-8 shrink-0 text-right text-[11px] tabular-nums text-foreground">{Math.round(value)}</span>
		</label>
	);
}

/** A 0.1-5 weight slider for the wolf force model (Advanced > Live tuning). */
export function PlainSlider({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
	return (
		<label className="flex min-h-11 items-center gap-2 md:min-h-7">
			<span className="w-24 shrink-0 text-[11px] leading-tight text-muted-foreground">{label}</span>
			<input type="range" min={0.1} max={5} step={0.1} value={value} aria-label={label} onChange={(e) => onChange(Number(e.target.value))} className="h-6 min-w-0 flex-1 accent-primary md:h-1.5" />
			<span className="w-8 shrink-0 text-right text-[11px] tabular-nums text-foreground">{value.toFixed(1)}</span>
		</label>
	);
}

/** A seconds slider on the non-linear live scale (0-60 s gets most of the travel); the value shows as "15s" / "2m". */
function SecondsSlider({ label, Icon, value, onChange }: { label: string; Icon: IconType; value: number; onChange: (sec: number) => void }) {
	return (
		<label className="flex min-h-11 items-center gap-2 md:min-h-7">
			<Icon className="size-3.5 shrink-0 text-muted-foreground" />
			<span className="w-[62px] shrink-0 text-[11px] text-muted-foreground">{label}</span>
			<input
				type="range"
				min={0}
				max={100}
				step={1}
				value={Math.round(liveSecondsToPosition(value))}
				aria-label={label}
				aria-valuetext={formatLiveSeconds(value)}
				onChange={(e) => onChange(liveSecondsFromPosition(Number(e.target.value)))}
				className="h-6 min-w-0 flex-1 accent-primary md:h-1.5"
			/>
			<span className="w-8 shrink-0 text-right text-[11px] tabular-nums text-foreground">{formatLiveSeconds(value)}</span>
		</label>
	);
}

/** 'Live map motion': follow the system's Reduce motion switch, or always animate (Advanced > Live tuning). */
export function MotionControl({ value, onChange }: { value: MotionMode; onChange: (m: MotionMode) => void }) {
	const [osReduced, setOsReduced] = useState(false);
	useEffect(() => {
		setOsReduced(osPrefersReducedMotion());
	}, []);
	const options: { id: MotionMode; label: string }[] = [
		{ id: "follow", label: "Follow system" },
		{ id: "always", label: "Always animate" },
	];
	return (
		<div className="flex flex-col gap-1 py-1">
			<div className="flex min-h-11 items-center gap-2 md:min-h-7">
				<span className="w-24 shrink-0 text-[11px] leading-tight text-muted-foreground">Live map motion</span>
				<div role="radiogroup" aria-label="Live map motion" className="grid min-w-0 flex-1 grid-cols-2 rounded-[8px] bg-muted/70 p-0.5 ring-1 ring-border/60">
					{options.map((o) => (
						<button
							key={o.id}
							type="button"
							role="radio"
							aria-checked={value === o.id}
							onClick={() => onChange(o.id)}
							className={`flex min-h-11 items-center justify-center rounded-[6px] px-1 text-[11px] leading-tight md:min-h-6 ${
								value === o.id ? "bg-background text-foreground shadow-sm ring-1 ring-border/60" : "text-muted-foreground hover:text-foreground"
							}`}
						>
							{o.label}
						</button>
					))}
				</div>
			</div>
			{value === "follow" && osReduced ? (
				<p className="text-[10px] leading-snug text-muted-foreground">Your system has Reduce motion on: wolves show state but don't move.</p>
			) : null}
		</div>
	);
}

/** Animation intensity 1 (minimal) to 5 (lively), a segmented control. */
function IntensityControl({ value, onChange }: { value: number; onChange: (n: number) => void }) {
	return (
		<div className="flex min-h-11 items-center gap-2 md:min-h-7">
			<Gauge className="size-3.5 shrink-0 text-muted-foreground" />
			<span className="w-[62px] shrink-0 text-[11px] text-muted-foreground">Intensity</span>
			<div role="radiogroup" aria-label="Animation intensity (1 minimal, 5 lively)" className="grid min-w-0 flex-1 grid-cols-5 rounded-[8px] bg-muted/70 p-0.5 ring-1 ring-border/60">
				{[1, 2, 3, 4, 5].map((n) => (
					<button
						key={n}
						type="button"
						role="radio"
						aria-checked={value === n}
						aria-label={`Intensity ${n}`}
						onClick={() => onChange(n)}
						className={`flex min-h-11 items-center justify-center rounded-[6px] text-[11px] tabular-nums md:min-h-6 ${
							value === n ? "bg-background text-foreground shadow-sm ring-1 ring-border/60" : "text-muted-foreground hover:text-foreground"
						}`}
					>
						{n}
					</button>
				))}
			</div>
		</div>
	);
}

const SELECT =
	"min-h-11 w-full min-w-0 rounded-[8px] border border-border/60 bg-background/70 px-2 text-xs text-foreground md:min-h-0 md:px-1.5 md:py-0.5";

export function SimpleControls({
	settings,
	changeSettings,
	domains,
	children,
}: {
	settings: GraphRenderSettings;
	changeSettings: Change;
	domains: readonly { name: string; label: string }[];
	/** The Groups editor and the Advanced section, rendered under the simple controls. */
	children?: ReactNode;
}) {
	return (
		<div className="flex flex-col gap-2">
			<Section title="Show">
				<div className="flex gap-2">
					<label className="flex min-w-0 flex-1 flex-col gap-0.5 text-[10px] text-muted-foreground">
						Group by
						<select
							aria-label="Group by"
							className={SELECT}
							value={settings.groupBy}
							onChange={(e) => changeSettings((cur) => ({ ...cur, groupBy: e.target.value as GroupBy }))}
						>
							<option value="domain">Domain</option>
							<option value="section">Section</option>
						</select>
					</label>
					<label className="flex min-w-0 flex-1 flex-col gap-0.5 text-[10px] text-muted-foreground">
						Domain
						<select
							aria-label="Domain"
							className={SELECT}
							value={settings.domain ?? ""}
							onChange={(e) => changeSettings((cur) => ({ ...cur, domain: e.target.value || null }))}
						>
							<option value="">All domains</option>
							{settings.domain && !domains.some((d) => d.name === settings.domain) && (
								<option value={settings.domain}>{settings.domain}</option>
							)}
							{domains.map((d) => (
								<option key={d.name} value={d.name}>
									{d.label}
								</option>
							))}
						</select>
					</label>
				</div>
				<div className="mt-1 flex flex-col">
				<Switch row label="Work items" checked={settings.layers.work} onChange={(on) => changeSettings((cur) => ({ ...cur, layers: { ...cur.layers, work: on } }))} />
				<Switch row label="Archived work" checked={settings.layers.archivedWork} onChange={(on) => changeSettings((cur) => ({ ...cur, layers: { ...cur.layers, archivedWork: on } }))} />
				<Switch row label="Den topics" checked={settings.layers.denTopics} onChange={(on) => changeSettings((cur) => ({ ...cur, layers: { ...cur.layers, denTopics: on } }))} />
				<Switch row label="Live" checked={settings.live.enabled} onChange={(on) => changeSettings((cur) => ({ ...cur, live: { ...cur.live, enabled: on } }))} />
				</div>
			</Section>
			<Section title="Labels">
				<Switch row writes="clusterLabels" label="Labels" checked={labelsOn(settings)} onChange={(on) => changeSettings((cur) => setLabels(cur, on))} />
				<SettingSlider
					label="Labels from zoom"
					min={0}
					max={100}
					step={10}
					value={toLadderPosition(settings.labelZoom, LABEL_ZOOM_LADDER)}
					display={labelZoomDisplay(settings.labelZoom)}
					onChange={(p) => changeSettings((cur) => ({ ...cur, labelZoom: fromLadderPosition(p, LABEL_ZOOM_LADDER) }))}
				/>
				<SettingSlider
					label="Section depth step"
					min={1}
					max={3}
					step={0.1}
					value={settings.sectionDepthStep}
					display={`${settings.sectionDepthStep.toFixed(1)}×`}
					onChange={(p) => changeSettings((cur) => ({ ...cur, sectionDepthStep: p }))}
				/>
				<SettingSlider
					label="Label size"
					min={0}
					max={100}
					step={10}
					value={toLadderPosition(settings.labelSize, LABEL_SIZE_LADDER)}
					display={sizeDisplay(settings.labelSize)}
					onChange={(p) => changeSettings((cur) => ({ ...cur, labelSize: fromLadderPosition(p, LABEL_SIZE_LADDER) }))}
				/>
				<SettingSlider
					label="Region name size"
					disabled={!settings.clusterLabels}
					min={0}
					max={100}
					step={10}
					value={toLadderPosition(settings.clusterLabelSize, CLUSTER_LABEL_SIZE_LADDER)}
					display={sizeDisplay(settings.clusterLabelSize)}
					onChange={(p) => changeSettings((cur) => ({ ...cur, clusterLabelSize: fromLadderPosition(p, CLUSTER_LABEL_SIZE_LADDER) }))}
				/>
			</Section>
			<Section title="Look">
				<SettingSlider
					label="Node size"
					min={0}
					max={100}
					step={10}
					value={toLadderPosition(settings.nodeSize, NODE_SIZE_LADDER)}
					display={sizeDisplay(settings.nodeSize)}
					onChange={(p) => changeSettings((cur) => ({ ...cur, nodeSize: fromLadderPosition(p, NODE_SIZE_LADDER) }))}
				/>
				<SettingSlider
					label="Line width"
					min={0}
					max={100}
					step={10}
					value={toLadderPosition(settings.edgeWidth, EDGE_WIDTH_LADDER)}
					display={sizeDisplay(settings.edgeWidth)}
					onChange={(p) => changeSettings((cur) => ({ ...cur, edgeWidth: fromLadderPosition(p, EDGE_WIDTH_LADDER) }))}
				/>
				<Switch row label="Dependency arrows" checked={settings.depArrows} onChange={(on) => changeSettings((cur) => ({ ...cur, depArrows: on }))} />
				<Switch row label="Shaded regions" checked={settings.regions.enabled} onChange={(on) => changeSettings((cur) => ({ ...cur, regions: { ...cur.regions, enabled: on } }))} />
				<SimpleSlider
					label="Region softness"
					Icon={Blend}
					value={softRegionsFromTuning(settings.regions)}
					onChange={(n) => changeSettings((cur) => ({ ...cur, regions: softRegionsToTuning(n, cur.regions) }))}
				/>
			</Section>
			<Section title="Layout">
				<SimpleSlider
					label="Spread"
					Icon={Expand}
					value={spreadFromPhysics(settings.physics)}
					onChange={(n) => changeSettings((cur) => ({ ...cur, physics: spreadToPhysics(n, cur.physics) }))}
				/>
				<label className="flex min-h-11 items-center justify-between gap-2 text-[11px] text-muted-foreground md:min-h-7">
					Depth anchor
					<select
						aria-label="Depth anchor"
						className="rounded border bg-background px-1 py-0.5 text-xs text-foreground"
						value={settings.physics.depthMode}
						onChange={(e) => changeSettings((cur) => ({ ...cur, physics: { ...cur.physics, depthMode: e.target.value as GraphRenderSettings["physics"]["depthMode"] } }))}
					>
						<option value="off">Off</option>
						<option value="vertical">Vertical (domains on top)</option>
						<option value="radial">Radial (domains at center)</option>
					</select>
				</label>
				<SettingSlider
					label="Depth strength"
					disabled={settings.physics.depthMode === "off"}
					min={0}
					max={100}
					step={5}
					value={toSliderPosition(settings.physics.depthStrength, DEPTH_STRENGTH_RANGE.min, DEPTH_STRENGTH_RANGE.max)}
					display={sizeDisplay(settings.physics.depthStrength)}
					onChange={(p) => changeSettings((cur) => ({ ...cur, physics: { ...cur.physics, depthStrength: fromSliderPosition(p, DEPTH_STRENGTH_RANGE.min, DEPTH_STRENGTH_RANGE.max) } }))}
				/>
				<SettingSlider
					label="Depth spacing"
					disabled={settings.physics.depthMode === "off"}
					min={0}
					max={100}
					step={5}
					value={toSliderPosition(settings.physics.depthSpacing, DEPTH_SPACING_RANGE.min, DEPTH_SPACING_RANGE.max)}
					display={sizeDisplay(settings.physics.depthSpacing)}
					onChange={(p) => changeSettings((cur) => ({ ...cur, physics: { ...cur.physics, depthSpacing: fromSliderPosition(p, DEPTH_SPACING_RANGE.min, DEPTH_SPACING_RANGE.max) } }))}
				/>
				<SettingSlider
					label="Base ring radius"
					disabled={settings.physics.depthMode !== "radial"}
					min={0}
					max={100}
					step={5}
					value={toSliderPosition(settings.physics.depthBaseRadius, DEPTH_BASE_RADIUS_RANGE.min, DEPTH_BASE_RADIUS_RANGE.max)}
					display={sizeDisplay(settings.physics.depthBaseRadius)}
					onChange={(p) => changeSettings((cur) => ({ ...cur, physics: { ...cur.physics, depthBaseRadius: fromSliderPosition(p, DEPTH_BASE_RADIUS_RANGE.min, DEPTH_BASE_RADIUS_RANGE.max) } }))}
				/>
			</Section>
			{settings.live.enabled && (
				<Section title="Live activity" Icon={Radio}>
					<SecondsSlider
						label="Fade-out"
						Icon={Ghost}
						value={settings.live.subagentFadeSec}
						onChange={(sec) => changeSettings((cur) => ({ ...cur, live: { ...cur.live, subagentFadeSec: sec } }))}
					/>
					<SecondsSlider
						label="Trails"
						Icon={Route}
						value={settings.live.trailSec}
						onChange={(sec) => changeSettings((cur) => ({ ...cur, live: { ...cur.live, trailSec: sec } }))}
					/>
					<IntensityControl
						value={settings.live.intensity}
						onChange={(n) => changeSettings((cur) => ({ ...cur, live: { ...cur.live, intensity: n } }))}
					/>
					<MotionControl value={settings.live.motion} onChange={(m) => changeSettings((cur) => ({ ...cur, live: { ...cur.live, motion: m } }))} />
					<PlainSlider label="Home pull" value={settings.live.homeSpring} onChange={(v) => changeSettings((cur) => ({ ...cur, live: { ...cur.live, homeSpring: v } }))} />
					<PlainSlider label="Subagent pull" value={settings.live.subPull} onChange={(v) => changeSettings((cur) => ({ ...cur, live: { ...cur.live, subPull: v } }))} />
					<Switch
						row
						label="Memory"
						Icon={Brain}
						checked={settings.live.memory}
						onChange={(on) => changeSettings((cur) => ({ ...cur, live: { ...cur.live, memory: on } }))}
					/>
				</Section>
			)}
			{children}
		</div>
	);
}
