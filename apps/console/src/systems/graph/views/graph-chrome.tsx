"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Eye, EyeOff, Home, PanelRightOpen, Settings } from "lucide-react";
import type { KbGraphNode } from "../model/kb-types";
import { GraphSearch, type SearchRow } from "./graph-search";
import type { GraphRenderSettings } from "../model/render-settings";
import type { GraphGroups } from "../model/groups";
import { GraphSettingsPanel } from "./graph-settings-panel";

export interface GraphChromeProps {
  settings: GraphRenderSettings;
  changeSettings: (update: (cur: GraphRenderSettings) => GraphRenderSettings) => void;
  /** The domains the map reports (the filter's options and the Groups editor's choices) and the visual groups. */
  domains?: readonly { name: string; label: string }[];
  wolves?: readonly string[];
  groups?: GraphGroups;
  changeGroups?: (update: (cur: GraphGroups) => GraphGroups) => void;
  isEmpty: boolean;
  query: string;
  onQuery: (q: string) => void;
  /** The nodes on the canvas, and the ones searchable but off it (work the Board switch hides). */
  nodes: readonly KbGraphNode[];
  extraNodes?: readonly KbGraphNode[];
  onPick: (row: SearchRow) => void;
  onHome: () => void;
  /** Set while a docked panel is closed: adds its reopen button to the row. */
  onOpenPanel?: () => void;
}

/** Phone width (under 768 px): the search collapses to an icon. */
function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(max-width: 767px)");
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return narrow;
}

const BTN =
  "flex size-11 items-center justify-center rounded-xl border border-border bg-card/85 text-muted-foreground shadow-lg backdrop-blur hover:text-foreground";

/** The row on top of the map. An empty graph has nothing to search, so it keeps only the gear (the settings are how an empty view gets un-emptied). */
export function GraphChrome({
  settings,
  changeSettings,
  domains,
  wolves,
  groups,
  changeGroups,
  isEmpty,
  query,
  onQuery,
  nodes,
  extraNodes,
  onPick,
  onHome,
  onOpenPanel,
}: GraphChromeProps) {
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const narrow = useNarrow();
  return (
    <div className="pointer-events-none absolute inset-x-2 top-2 z-10 flex flex-col items-end gap-2">
      <div className="pointer-events-auto flex min-w-0 items-start gap-2">
        {!isEmpty && <GraphSearch query={query} onQuery={onQuery} nodes={nodes} extraNodes={extraNodes} onPick={onPick} inputRef={inputRef} narrow={narrow} />}
        {!isEmpty && (
          <button type="button" aria-label="Fit graph in view" onClick={onHome} className={BTN}>
            <Home className="size-4" />
          </button>
        )}
        <button
          type="button"
          aria-label="Private view"
          aria-pressed={settings.privateView}
          title="Private view"
          onClick={() => changeSettings((c) => ({ ...c, privateView: !c.privateView }))}
          className={BTN}
        >
          {settings.privateView ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
        {onOpenPanel && (
          <button type="button" aria-label="Open the Knowledge panel" title="Open the Knowledge panel" onClick={onOpenPanel} className={BTN}>
            <PanelRightOpen className="size-4" />
          </button>
        )}
        <button type="button" aria-label="Graph settings" aria-expanded={open} onClick={() => setOpen((o) => !o)} className={BTN}>
          <Settings className="size-4" />
        </button>
      </div>
      {open && (
        <div className="pointer-events-auto flex max-h-[70vh] w-72 max-w-full flex-col rounded-xl border border-border bg-card p-3 shadow-lg">
          <GraphSettingsPanel
            settings={settings}
            changeSettings={changeSettings}
            domains={domains}
            wolves={wolves}
            groups={groups}
            changeGroups={changeGroups}
          />
        </div>
      )}
    </div>
  );
}
