"use client";
// The graph's settings panel body: the simple controls up front (presets, Live tuning, Live overlay), then Groups and the collapsed Advanced section.
// Every control writes through changeSettings; the owner (the graph page) persists them.
import { ChevronRight as ChevronRightIcon } from "lucide-react";
import { FactoryTuningControls } from "./factory-tuning-controls"; // TEMP factory tuning: remove after values are chosen (work-wolfpack-YP16nuz)
import { SettingSlider, SimpleControls, sizeDisplay } from "./graph-simple-controls";
import { GroupsEditor } from "./groups-editor";
import {
  CHARGE_RANGE,
  CLUSTER_PULL_RANGE,
  GRAVITY_RANGE,
  LINK_DISTANCE_RANGE,
  LINK_STRENGTH_RANGE,
  REGION_BLUR_LADDER,
  REGION_DILATION_LADDER,
  REGION_EDGE_ALPHA_LADDER,
  VELOCITY_DECAY_RANGE,
  fromLadderPosition,
  fromOffSliderPosition,
  fromSliderPosition,
  toLadderPosition,
  toOffSliderPosition,
  toSliderPosition,
  type GraphRenderSettings,
} from "../model/render-settings";
import type { GraphGroups } from "../model/groups";

export interface SettingsDomain {
  name: string;
  label: string;
}

type RenderSettings = GraphRenderSettings;

export function GraphSettingsPanel({
  settings,
  changeSettings,
  domains = [],
  wolves,
  groups,
  changeGroups,
}: {
  settings: GraphRenderSettings;
  changeSettings: (update: (cur: RenderSettings) => RenderSettings) => void;
  /** The domains the librarian reports (the filter's options). */
  domains?: readonly SettingsDomain[];
  /** The pack's wolf names (the Wolves checklist). */
  wolves?: readonly string[];
  /** Visual domain groups and how to change them; absent = no Groups section. */
  groups?: GraphGroups;
  changeGroups?: (update: (cur: GraphGroups) => GraphGroups) => void;
}) {
  const r = settings.regions;
  const p = settings.physics;
  return (
    <div className="flex min-h-0 flex-col gap-2 overflow-y-auto overscroll-contain pr-1">
      <SimpleControls settings={settings} changeSettings={changeSettings} domains={domains} wolves={wolves}>
        <FactoryTuningControls />
        {groups && changeGroups && (
          <div data-section="Groups">
            <GroupsEditor groups={groups} changeGroups={changeGroups} domains={domains} />
          </div>
        )}
        <details data-section="Advanced" className="group rounded-[10px] border border-border/60 bg-background/40 px-2">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-[11px] font-medium text-muted-foreground md:min-h-7 [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon className="size-3.5 transition-transform group-open:rotate-90 motion-reduce:transition-none" />
            Advanced
          </summary>
          <div className="flex flex-col gap-1.5 pb-2 pt-1">
            <SettingSlider
              label="Node repulsion"
              min={0}
              max={100}
              step={5}
              value={toSliderPosition(-p.chargeStrength, -CHARGE_RANGE.max, -CHARGE_RANGE.min)}
              display={`-${Math.round(-p.chargeStrength)}`}
              onChange={(q) =>
                changeSettings((cur) => ({ ...cur, physics: { ...cur.physics, chargeStrength: -fromSliderPosition(q, -CHARGE_RANGE.max, -CHARGE_RANGE.min) } }))
              }
            />
            <SettingSlider
              label="Edge attraction"
              min={0}
              max={100}
              step={5}
              value={toSliderPosition(p.linkStrength, LINK_STRENGTH_RANGE.min, LINK_STRENGTH_RANGE.max)}
              display={sizeDisplay(p.linkStrength)}
              onChange={(q) =>
                changeSettings((cur) => ({
                  ...cur,
                  physics: { ...cur.physics, linkStrength: fromSliderPosition(q, LINK_STRENGTH_RANGE.min, LINK_STRENGTH_RANGE.max) },
                }))
              }
            />
            <SettingSlider
              label="Edge length"
              min={0}
              max={100}
              step={5}
              value={toSliderPosition(p.linkDistance, LINK_DISTANCE_RANGE.min, LINK_DISTANCE_RANGE.max)}
              display={sizeDisplay(p.linkDistance)}
              onChange={(q) =>
                changeSettings((cur) => ({
                  ...cur,
                  physics: { ...cur.physics, linkDistance: fromSliderPosition(q, LINK_DISTANCE_RANGE.min, LINK_DISTANCE_RANGE.max) },
                }))
              }
            />
            <SettingSlider
              label="Central pull"
              min={0}
              max={100}
              step={5}
              value={toSliderPosition(p.gravity, GRAVITY_RANGE.min, GRAVITY_RANGE.max)}
              display={sizeDisplay(p.gravity)}
              onChange={(q) =>
                changeSettings((cur) => ({ ...cur, physics: { ...cur.physics, gravity: fromSliderPosition(q, GRAVITY_RANGE.min, GRAVITY_RANGE.max) } }))
              }
            />
            <SettingSlider
              label="Cluster pull"
              min={0}
              max={100}
              step={5}
              value={toOffSliderPosition(p.clusterPull, CLUSTER_PULL_RANGE.min, CLUSTER_PULL_RANGE.max)}
              display={p.clusterPull <= 0 ? "off" : sizeDisplay(p.clusterPull)}
              onChange={(q) =>
                changeSettings((cur) => ({
                  ...cur,
                  physics: { ...cur.physics, clusterPull: fromOffSliderPosition(q, CLUSTER_PULL_RANGE.min, CLUSTER_PULL_RANGE.max) },
                }))
              }
            />
            <SettingSlider
              label="Friction"
              min={0}
              max={100}
              step={5}
              value={toSliderPosition(p.velocityDecay, VELOCITY_DECAY_RANGE.min, VELOCITY_DECAY_RANGE.max)}
              display={sizeDisplay(p.velocityDecay)}
              onChange={(q) =>
                changeSettings((cur) => ({
                  ...cur,
                  physics: { ...cur.physics, velocityDecay: fromSliderPosition(q, VELOCITY_DECAY_RANGE.min, VELOCITY_DECAY_RANGE.max) },
                }))
              }
            />
            <SettingSlider
              label="Dilation"
              disabled={!r.enabled}
              min={0}
              max={100}
              step={10}
              value={toLadderPosition(r.dilation, REGION_DILATION_LADDER)}
              display={sizeDisplay(r.dilation)}
              onChange={(q) => changeSettings((cur) => ({ ...cur, regions: { ...cur.regions, dilation: fromLadderPosition(q, REGION_DILATION_LADDER) } }))}
            />
            <SettingSlider
              label="Blur"
              disabled={!r.enabled}
              min={0}
              max={100}
              step={10}
              value={toLadderPosition(r.blur, REGION_BLUR_LADDER)}
              display={sizeDisplay(r.blur)}
              onChange={(q) => changeSettings((cur) => ({ ...cur, regions: { ...cur.regions, blur: fromLadderPosition(q, REGION_BLUR_LADDER) } }))}
            />
            <SettingSlider
              label="Edge alpha"
              disabled={!r.enabled}
              min={0}
              max={100}
              step={10}
              value={toLadderPosition(r.edgeAlpha, REGION_EDGE_ALPHA_LADDER)}
              display={sizeDisplay(r.edgeAlpha)}
              onChange={(q) => changeSettings((cur) => ({ ...cur, regions: { ...cur.regions, edgeAlpha: fromLadderPosition(q, REGION_EDGE_ALPHA_LADDER) } }))}
            />
          </div>
        </details>
      </SimpleControls>
    </div>
  );
}
