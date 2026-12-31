"use client";
import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { GraphCanvasRenderer, type CanvasColors } from "./canvas/graph-canvas";
import { GraphChrome } from "./graph-chrome";
import { GraphPane } from "./graph-pane";
import type { SearchRow } from "./graph-search";
import { GRAPH_COLOR_TOKENS } from "../model/graph-style";
import { firstTokenHex, tokenHex, watchTheme } from "./token-hex";
import { withBranchTrees } from "../model/branch-canvas";
import type { BranchTrees } from "../hooks";
import {
  describeNode,
  filterDomain,
  filterDenTopics,
  filterEmptyFactory,
  filterWorkLayer,
  filterWorkspaces,
  rendererFeed,
  toCanvasData,
  visibleNodeIds,
} from "../model/kb-graph-model";
import { layoutPositions, resolvePositions, storedPositions, type Camera, type PositionMap } from "../model/graph-persistence";
import { planetsOverlap } from "../model/planets";
import type { GraphRenderSettings } from "../model/render-settings";
import type { GraphGroups } from "../model/groups";
import type { WorkspaceGroup } from "../model/workspace-groups";
import type { KbGraph } from "../model/kb-types";
import type { Position } from "../model/geometry";
import type { PositionsPref } from "../api";

export interface GraphViewProps {
  graph: KbGraph;
  settings: GraphRenderSettings;
  changeSettings: (update: (cur: GraphRenderSettings) => GraphRenderSettings) => void;
  groups: GraphGroups;
  /** Workspace bubbles from the pack graph (not stored; separate from the user groups). */
  workspaces?: WorkspaceGroup[];
  /** Branch rows by workspace node id: drawn as trees inside the workspace bubbles. */
  branches?: BranchTrees;
  /** The pack's wolf names, for the Wolves checklist. */
  wolves?: readonly string[];
  changeGroups?: (update: (cur: GraphGroups) => GraphGroups) => void;
  /** Saved positions and camera. The renderer waits for them (null = still loading); unreadable prefs arrive as an empty value. */
  stored: PositionsPref | null;
  commitPositions: (positions: PositionMap) => void;
  commitCamera: (camera: Camera) => void;
  /** The renderer once it exists, null when it goes; the live overlay attaches through this. */
  onRenderer?: (renderer: GraphCanvasRenderer | null) => void;
  /** A hash route for the clicked node. */
  onOpen: (href: string) => void;
  /** Controlled selection (the Knowledge page holds it, the docked panel shows the entry). Absent: the view keeps its own. */
  selectedId?: string | null;
  /** Told when the user picks or clears a node. */
  onSelect?: (id: string | null) => void;
  /** The page docks the selection in its own panel: the pop-up card is not drawn. */
  docked?: boolean;
  /** The docked panel is closed: the toolbar offers a button to reopen it. */
  onOpenPanel?: () => void;
}

const CAMERA_SAVE_MS = 250;

/** The theme as the renderer paints it: four tokens as hex, and the canvas background. */
function readTheme(): { colors: CanvasColors; background: string } {
  return {
    colors: {
      node: tokenHex(GRAPH_COLOR_TOKENS.node),
      edge: tokenHex(GRAPH_COLOR_TOKENS.edge),
      label: tokenHex(GRAPH_COLOR_TOKENS.label),
      hoverText: tokenHex(GRAPH_COLOR_TOKENS.hoverText),
    },
    // --wp-canvas-bg is set only by a mounted thread: elsewhere the page background is the canvas.
    background: firstTokenHex(["--wp-canvas-bg", "--background"]),
  };
}

/** The map: a canvas the renderer owns, with the search and settings chrome on top. The renderer is built once; later data only feeds it. */
export function GraphView(props: GraphViewProps) {
  const { graph: rawGraph, settings, changeSettings, groups, workspaces, branches, stored, onRenderer } = props;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<GraphCanvasRenderer | null>(null);
  // Callbacks and late-arriving values are read through one ref, so the renderer's own callbacks never go stale.
  const live = useRef(props);
  live.current = props;
  const known = useRef<Map<string, Position>>(new Map());
  const applied = useRef<{ planets: boolean; key: string } | undefined>(undefined);
  const [renderer, setRenderer] = useState<GraphCanvasRenderer | null>(null);
  const [theme, setTheme] = useState(() => (typeof document === "undefined" ? null : readTheme()));
  const [query, setQuery] = useState("");
  const [ownSelected, setOwnSelected] = useState<string | null>(null);
  const selected = props.selectedId !== undefined ? props.selectedId : ownSelected;
  const setSelected = (id: string | null): void => {
    setOwnSelected(id);
    live.current.onSelect?.(id);
  };

  const hadSelection = useRef(selected);
  useEffect(() => {
    if (hadSelection.current && !selected) rendererRef.current?.setSelectedNode(null);
    hadSelection.current = selected;
  }, [selected]);

  const liveTopics = settings.live.topics;
  const graph = useMemo(
    () =>
      filterDomain(
        filterEmptyFactory(
          filterWorkspaces(filterDenTopics(filterWorkLayer(rawGraph, settings.layers), { topics: liveTopics }), settings.layers),
          settings.layers,
        ),
        settings.domains,
      ),
    // Only live.topics shapes the graph; the other live fields drive the overlay, so they must not rebuild it.
    [rawGraph, settings.layers, liveTopics, settings.domains],
  );
  // Deferred inputs: React renders the adapt (toCanvasData) at low priority, so a large payload yields to input.
  // The Workspaces switch off: no workspace groups and no branch trees reach the canvas (the Workspace nodes, trees and glow groups are built from these).
  const wsOn = settings.layers.workspaces;
  const adaptInput = useMemo(
    () => ({
      graph,
      groupBy: settings.groupBy,
      layoutMode: settings.layoutMode,
      groups,
      work: settings.layers.work,
      workspaces: wsOn ? workspaces : undefined,
      branches: wsOn ? branches : undefined,
    }),
    [graph, settings.groupBy, settings.layoutMode, groups, settings.layers.work, workspaces, branches, wsOn],
  );
  const deferred = useDeferredValue(adaptInput);
  const canvas = useMemo(
    () =>
      withBranchTrees(
        toCanvasData(deferred.graph, { groupBy: deferred.groupBy, layoutMode: deferred.layoutMode, groups: deferred.groups, work: deferred.work }),
        deferred.branches ?? {},
        deferred.workspaces ?? [],
      ),
    [deferred],
  );
  const matches = useMemo(() => visibleNodeIds(graph.nodes, query), [graph, query]);
  const isEmpty = graph.nodes.length === 0;
  const hidden = useMemo(() => {
    const on = new Set(graph.nodes.map((n) => n.id));
    return rawGraph.nodes.filter((n) => !on.has(n.id));
  }, [rawGraph, graph]);
  // The pane's card: built from the whole graph, so a node the Board switch hides still has one.
  const card = useMemo(() => (selected ? describeNode(rawGraph, selected) : null), [rawGraph, selected]);
  // A hit on the map: the camera flies there; either way its card opens.
  const pick = (row: SearchRow) => {
    if (row.onGraph) rendererRef.current?.focusOn([row.id], 3, true);
    rendererRef.current?.setSelectedNode(row.id);
    setSelected(row.id);
  };
  const focusIds = (ids: string[]) => {
    rendererRef.current?.focusOn(ids, 3, true);
  };
  const ready = stored !== null;

  useEffect(() => {
    setTheme(readTheme());
    return watchTheme(() => setTheme(readTheme()));
  }, []);

  const save = (positions: PositionMap, planets: boolean) => {
    const keyed = storedPositions(positions, planets);
    for (const [id, p] of Object.entries(keyed)) known.current.set(id, p);
    live.current.commitPositions(keyed);
  };

  // Build the renderer once the prefs are in and there is a canvas; flush the last camera when it goes.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el || isEmpty || !ready) return;
    let last: Camera | null = live.current.stored?.camera ?? null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (last) live.current.commitCamera(last);
    };
    for (const [id, p] of Object.entries(live.current.stored?.positions ?? {})) known.current.set(id, p);
    const r = new GraphCanvasRenderer(
      el,
      {
        onSelect: setSelected,
        onStageClick: () => r.setSelectedNode(null),
        onCameraMove: (c) => {
          last = c;
          if (timer) clearTimeout(timer);
          timer = setTimeout(flush, CAMERA_SAVE_MS);
        },
        onCommit: (positions) => save(positions, applied.current?.planets ?? false),
      },
      last,
    );
    rendererRef.current = r;
    setRenderer(r);
    onRenderer?.(r);
    return () => {
      flush();
      r.destroy();
      rendererRef.current = null;
      setRenderer(null);
      onRenderer?.(null);
    };
    // Built once per canvas; the stored value and the callbacks are read through `live`.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [isEmpty, ready]);

  // Data: bodies already placed keep their spot (the renderer's, then the saved ones); only new nodes are laid out and saved.
  useEffect(() => {
    if (!renderer || !theme) return;
    const planets = !!canvas.planets;
    const switched = !!applied.current && applied.current.planets !== planets;
    const saved = layoutPositions(known.current, planets);
    const have = switched ? new Map<string, Position>() : renderer.positions();
    for (const [id, p] of saved) if (!have.has(id)) have.set(id, p);
    const { positions, added, capped } = resolvePositions(canvas.nodes, canvas.edges, have, {
      clusters: canvas.clusters,
      groups: canvas.groups,
      planets: canvas.planets,
      depSprings: { edges: canvas.depSprings },
      linkLengths: canvas.linkLengths,
    });
    if (added.length > 0 && !capped) save(Object.fromEntries(added.map((id) => [id, positions.get(id)!])), planets);
    renderer.setSavedWorkspace(layoutPositions(known.current, planets));
    renderer.setData({ ...rendererFeed(canvas, positions), colors: theme.colors });
    const key = canvas.planets ? JSON.stringify(canvas.planets) : "";
    const tangled = !!canvas.planets && key !== applied.current?.key && planetsOverlap(canvas.planets, positions);
    applied.current = { planets, key };
    // A capped first layout is not saved as it is: the live sim (parked after setData) is warmed up, settles it a frame at a time, and its rest state is committed.
    if (capped || tangled) renderer.settleLayout(switched);
    if (switched) renderer.fit();
  }, [renderer, canvas, theme]);

  useEffect(() => {
    renderer?.setSettings(settings);
    renderer?.setRegionTuning(settings.regions);
    renderer?.setPhysicsTuning(settings.physics);
  }, [renderer, settings]);

  useEffect(() => {
    renderer?.setHighlight(query.trim() ? matches : null);
  }, [renderer, matches, query]);

  return (
    <div className="relative flex h-full w-full overflow-hidden bg-background">
      <div className="relative h-full min-w-0 flex-1">
        {isEmpty ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 p-6 text-center">
            <p className="text-lg font-medium text-foreground">Nothing to show</p>
            <p className="text-sm text-muted-foreground">
              {settings.domains
                ? `The ${settings.domains.length === 1 ? `${settings.domains[0]} domain has` : "selected domains have"} no nodes in this view.`
                : "The knowledge base has no nodes yet."}
            </p>
          </div>
        ) : (
          <canvas ref={canvasRef} className="absolute inset-0 size-full touch-none" style={{ background: theme?.background }} />
        )}
        <GraphChrome
          settings={settings}
          changeSettings={changeSettings}
          domains={graph.domains}
          wolves={props.wolves}
          groups={groups}
          changeGroups={props.changeGroups}
          isEmpty={isEmpty}
          query={query}
          onQuery={setQuery}
          nodes={graph.nodes}
          extraNodes={hidden}
          onPick={pick}
          onHome={() => rendererRef.current?.fit()}
          onOpenPanel={props.onOpenPanel}
        />
      </div>
      {!props.docked && card && selected && (
        <GraphPane
          key={selected}
          card={card}
          privateView={settings.privateView}
          onClose={() => setSelected(null)}
          onFocus={focusIds}
          onSelectNode={(id) => {
            rendererRef.current?.focusOn([id], 3, true);
            rendererRef.current?.setSelectedNode(id);
            setSelected(id);
          }}
          onOpen={(href) => live.current.onOpen(href)}
        />
      )}
    </div>
  );
}
