"use client";

/**
 * The up-front part of the graph settings panel (work-wolfpack-p3u1m0T), in this order:
 *   Show          Group by + Domains on one row, then the Board / Labels / Live switches.
 *   Layout        Spread and Soft regions (value on the right).
 *   Live activity Fade-out, Trails, Intensity, Memory; rendered only while Live is on.
 * The Groups editor and the Advanced section follow as `children`. All state lives in the same GraphRenderSettings the Advanced
 * section edits; the mappings are pure (src/core/graph/simple-settings.ts), so an Advanced edit moves these sliders.
 *
 * Mac-style: translucent controls, hairline borders, switch thumbs on a short spring (a CSS cubic-bezier with overshoot, switched
 * off under prefers-reduced-motion), lucide icons, theme variables only. No tooltips in the panel: they covered the labels, so
 * every control carries its name as a visible label and an aria-label. Phone (below md): rows are at least 44 px high.
 *
 * Archived work and den topics are always hidden (no switch). Open work is `layers.work`; `layers.workspaces` hides Workspace nodes and branch trees.
 */

import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import type { MotionMode } from "../model/live/motion-mode";
import { labelsOn, setLabels, softRegionsFromTuning, softRegionsToTuning, spreadFromPhysics, spreadToPhysics } from "../model/simple-settings";
import { Box, Brain, ChevronDown, Gauge, Home, Radio } from "lucide-react";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "../../../shared/ui/dropdown-menu";
import { Slider, Switch as UiSwitch } from "../../../shared/ui/controls";
import { Section as UiSection } from "../../../shared/ui/layout";
import {
  CLUSTER_LABEL_SIZE_LADDER,
  EDGE_WIDTH_LADDER,
  LABEL_SIZE_LADDER,
  LABEL_ZOOM_LADDER,
  NODE_SIZE_LADDER,
  DEPTH_BASE_RADIUS_RANGE,
  DEPTH_SPACING_RANGE,
  DEPTH_STRENGTH_RANGE,
  fromLadderPosition,
  fromSliderPosition,
  labelZoomDisplay,
  toLadderPosition,
  toSliderPosition,
  formatLiveSeconds,
  liveSecondsFromPosition,
  liveSecondsToPosition,
  type GraphRenderSettings,
  type GroupBy,
} from "../model/render-settings";

type Change = (update: (cur: GraphRenderSettings) => GraphRenderSettings) => void;
type IconType = ComponentType<{ className?: string }>;

/** One titled card of the panel. */
function Section({ title, Icon, children }: { title: string; Icon?: IconType; children: ReactNode }) {
  return (
    <UiSection card title={title} icon={Icon}>
      {children}
    </UiSection>
  );
}

/** Compact size display for the log sliders: "2", "1.6", "0.75". */
export function sizeDisplay(v: number): string {
  return `${v >= 1 ? Math.round(v * 10) / 10 : Math.round(v * 100) / 100}`;
}

export function SettingSlider(props: {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  display?: string;
  onChange: (v: number) => void;
  disabled?: boolean;
  valueText?: string;
}) {
  return <Slider dense {...props} />;
}

/** A switch row: label left, switch right, optional icon. */
function Switch({
  label,
  Icon,
  checked,
  onChange,
  writes,
}: {
  label: string;
  Icon?: IconType;
  checked: boolean;
  onChange: (on: boolean) => void;
  row?: boolean;
  writes?: string;
}) {
  return <UiSwitch dense label={label} icon={Icon} checked={checked} onCheckedChange={onChange} writes={writes} />;
}

/** A 0-100 slider: the shared row (label + value on one line, slim track below). */
function SimpleSlider({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  return <SettingSlider label={label} min={0} max={100} step={1} value={Math.round(value)} onChange={onChange} />;
}

/** A 0.1-5 weight slider for the wolf force model (Advanced > Live tuning). */
export function PlainSlider({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return <SettingSlider label={label} min={0.1} max={5} step={0.1} value={value} display={value.toFixed(1)} onChange={onChange} />;
}

/** A seconds slider on the non-linear live scale (0-60 s gets most of the travel); the value shows as "15s" / "2m". */
function SecondsSlider({ label, value, onChange }: { label: string; value: number; onChange: (sec: number) => void }) {
  return (
    <SettingSlider
      label={label}
      min={0}
      max={100}
      step={1}
      value={Math.round(liveSecondsToPosition(value))}
      display={formatLiveSeconds(value)}
      valueText={formatLiveSeconds(value)}
      onChange={(p) => onChange(liveSecondsFromPosition(p))}
    />
  );
}

/** 'Motion': on (default) or off; off stops all live movement and ignores the system's Reduce motion switch. */
export function MotionControl({ value, onChange }: { value: MotionMode; onChange: (m: MotionMode) => void }) {
  const options: { id: MotionMode; label: string }[] = [
    { id: "on", label: "On" },
    { id: "off", label: "Off" },
  ];
  return (
    <div className="flex flex-col gap-1 py-1">
      <div className="flex min-h-11 items-center gap-2 md:min-h-7">
        <span className="w-24 shrink-0 text-[11px] leading-tight text-muted-foreground">Motion</span>
        <div role="radiogroup" aria-label="Motion" className="grid min-w-0 flex-1 grid-cols-2 rounded-[8px] bg-muted/70 p-0.5 ring-1 ring-border/60">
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
    </div>
  );
}

/** Animation intensity 1 (minimal) to 5 (lively), a segmented control. */
function IntensityControl({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <div className="flex min-h-11 items-center gap-2 md:min-h-7">
      <Gauge className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="w-[62px] shrink-0 text-[11px] text-muted-foreground">Intensity</span>
      <div
        role="radiogroup"
        aria-label="Animation intensity (1 minimal, 5 lively)"
        className="grid min-w-0 flex-1 grid-cols-5 rounded-[8px] bg-muted/70 p-0.5 ring-1 ring-border/60"
      >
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

/** A dropdown checklist: `selected` null = all. Ticking every option or none reads as all (null); the trigger names the choice. */
function ChecklistMenu({
  label,
  hideLabel,
  allLabel,
  countNoun,
  options,
  selected,
  onChange,
}: {
  label: string;
  /** No heading text above the menu (the row above already says it); the trigger keeps `label` as its aria-label. */
  hideLabel?: boolean;
  allLabel: string;
  countNoun: string;
  options: readonly { value: string; label: string }[];
  selected: readonly string[] | null;
  onChange: (next: string[] | null) => void;
}) {
  const on = (v: string) => selected === null || selected.includes(v);
  const toggle = (v: string, checked: boolean) => {
    const base = selected ?? options.map((o) => o.value);
    const next = checked ? [...new Set([...base, v])] : base.filter((x) => x !== v);
    onChange(next.length === 0 || options.every((o) => next.includes(o.value)) ? null : next);
  };
  const chosen = selected === null ? [] : options.filter((o) => selected.includes(o.value));
  const text = chosen.length === 0 ? allLabel : chosen.length === 1 ? chosen[0]!.label : `${chosen.length} ${countNoun}`;
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-[10px] text-muted-foreground">
      {hideLabel ? null : label}
      <DropdownMenu>
        <DropdownMenuTrigger aria-label={label} className={`${SELECT} flex items-center justify-between gap-1 text-left`}>
          <span className="truncate">{text}</span>
          <ChevronDown aria-hidden="true" className="size-3.5 shrink-0" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-72">
          {options.length === 0 && <div className="px-3 py-2 text-xs text-muted-foreground">None yet</div>}
          {options.map((o) => (
            <DropdownMenuCheckboxItem
              key={o.value}
              checked={on(o.value)}
              onCheckedChange={(c) => toggle(o.value, c === true)}
              onSelect={(e) => e.preventDefault()}
            >
              {o.label}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

const SELECT = "min-h-11 w-full min-w-0 rounded-[8px] border border-border/60 bg-background/70 px-2 text-xs text-foreground md:min-h-0 md:px-1.5 md:py-0.5";

export function SimpleControls({
  settings,
  changeSettings,
  domains,
  wolves,
  children,
}: {
  settings: GraphRenderSettings;
  changeSettings: Change;
  domains: readonly { name: string; label: string }[];
  /** The pack's wolf names (the Wolves checklist's options). */
  wolves?: readonly string[];
  /** The Groups editor and the Advanced section, rendered under the simple controls. */
  children?: ReactNode;
}) {
  const wolfNames = wolves;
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
          <ChecklistMenu
            label="Domains"
            allLabel="All domains"
            countNoun="domains"
            options={[
              ...domains.map((d) => ({ value: d.name, label: d.label })),
              ...(settings.domains ?? []).filter((n) => !domains.some((d) => d.name === n)).map((n) => ({ value: n, label: n })),
            ]}
            selected={settings.domains}
            onChange={(next) => changeSettings((cur) => ({ ...cur, domains: next }))}
          />
        </div>
        <div className="mt-1 flex flex-col">
          <Switch
            row
            label="Work items"
            checked={settings.layers.work}
            onChange={(on) => changeSettings((cur) => ({ ...cur, layers: { ...cur.layers, work: on } }))}
          />
          <Switch
            row
            label="Workspaces"
            checked={settings.layers.workspaces}
            onChange={(on) => changeSettings((cur) => ({ ...cur, layers: { ...cur.layers, workspaces: on } }))}
          />
          <Switch
            row
            label="Wolves"
            checked={settings.live.enabled}
            onChange={(on) => changeSettings((cur) => ({ ...cur, live: { ...cur.live, enabled: on } }))}
          />
          {settings.live.enabled && (
            <div className="mt-1 flex">
              <ChecklistMenu
                label="Wolves"
                hideLabel
                allLabel="All wolves"
                countNoun="wolves"
                options={[...(wolfNames ?? []), ...(settings.wolves ?? []).filter((n) => !(wolfNames ?? []).includes(n))].map((n) => ({ value: n, label: n }))}
                selected={settings.wolves}
                onChange={(next) => changeSettings((cur) => ({ ...cur, wolves: next }))}
              />
            </div>
          )}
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
        <Switch
          row
          label="Shaded regions"
          checked={settings.regions.enabled}
          onChange={(on) => changeSettings((cur) => ({ ...cur, regions: { ...cur.regions, enabled: on } }))}
        />
        <SimpleSlider
          label="Region softness"
          value={softRegionsFromTuning(settings.regions)}
          onChange={(n) => changeSettings((cur) => ({ ...cur, regions: softRegionsToTuning(n, cur.regions) }))}
        />
      </Section>
      <Section title="Layout">
        <SimpleSlider
          label="Spread"
          value={spreadFromPhysics(settings.physics)}
          onChange={(n) => changeSettings((cur) => ({ ...cur, physics: spreadToPhysics(n, cur.physics) }))}
        />
        <label className="flex min-h-11 items-center justify-between gap-2 text-[11px] text-muted-foreground md:min-h-7">
          Depth anchor
          <select
            aria-label="Depth anchor"
            className="rounded border bg-background px-1 py-0.5 text-xs text-foreground"
            value={settings.physics.depthMode}
            onChange={(e) =>
              changeSettings((cur) => ({ ...cur, physics: { ...cur.physics, depthMode: e.target.value as GraphRenderSettings["physics"]["depthMode"] } }))
            }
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
          onChange={(p) =>
            changeSettings((cur) => ({
              ...cur,
              physics: { ...cur.physics, depthStrength: fromSliderPosition(p, DEPTH_STRENGTH_RANGE.min, DEPTH_STRENGTH_RANGE.max) },
            }))
          }
        />
        <SettingSlider
          label="Depth spacing"
          disabled={settings.physics.depthMode === "off"}
          min={0}
          max={100}
          step={5}
          value={toSliderPosition(settings.physics.depthSpacing, DEPTH_SPACING_RANGE.min, DEPTH_SPACING_RANGE.max)}
          display={sizeDisplay(settings.physics.depthSpacing)}
          onChange={(p) =>
            changeSettings((cur) => ({
              ...cur,
              physics: { ...cur.physics, depthSpacing: fromSliderPosition(p, DEPTH_SPACING_RANGE.min, DEPTH_SPACING_RANGE.max) },
            }))
          }
        />
        <SettingSlider
          label="Base ring radius"
          disabled={settings.physics.depthMode !== "radial"}
          min={0}
          max={100}
          step={5}
          value={toSliderPosition(settings.physics.depthBaseRadius, DEPTH_BASE_RADIUS_RANGE.min, DEPTH_BASE_RADIUS_RANGE.max)}
          display={sizeDisplay(settings.physics.depthBaseRadius)}
          onChange={(p) =>
            changeSettings((cur) => ({
              ...cur,
              physics: { ...cur.physics, depthBaseRadius: fromSliderPosition(p, DEPTH_BASE_RADIUS_RANGE.min, DEPTH_BASE_RADIUS_RANGE.max) },
            }))
          }
        />
      </Section>
      {settings.live.enabled && (
        <Section title="Live activity" Icon={Radio}>
          <SecondsSlider
            label="Fade-out"
            value={settings.live.subagentFadeSec}
            onChange={(sec) => changeSettings((cur) => ({ ...cur, live: { ...cur.live, subagentFadeSec: sec } }))}
          />
          <SecondsSlider
            label="Trails"
            value={settings.live.trailSec}
            onChange={(sec) => changeSettings((cur) => ({ ...cur, live: { ...cur.live, trailSec: sec } }))}
          />
          <IntensityControl value={settings.live.intensity} onChange={(n) => changeSettings((cur) => ({ ...cur, live: { ...cur.live, intensity: n } }))} />
          <MotionControl value={settings.live.motion} onChange={(m) => changeSettings((cur) => ({ ...cur, live: { ...cur.live, motion: m } }))} />
          <PlainSlider
            label="Home pull"
            value={settings.live.homeSpring}
            onChange={(v) => changeSettings((cur) => ({ ...cur, live: { ...cur.live, homeSpring: v } }))}
          />
          <PlainSlider
            label="Subagent pull"
            value={settings.live.subPull}
            onChange={(v) => changeSettings((cur) => ({ ...cur, live: { ...cur.live, subPull: v } }))}
          />
          <Switch
            row
            label="Home"
            Icon={Home}
            checked={settings.live.home}
            onChange={(on) => changeSettings((cur) => ({ ...cur, live: { ...cur.live, home: on } }))}
          />
          <Switch
            row
            label="Topic nodes"
            Icon={Box}
            checked={settings.live.topics}
            onChange={(on) => changeSettings((cur) => ({ ...cur, live: { ...cur.live, topics: on } }))}
          />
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
