"use client";
// One Prompts graph: a layered left-to-right DAG drawn by React Flow (as the Work task graph is), laid out by model/graph-layout.
// Node look: title, host marker (hub / wolfd), editable (pen) or read-only (lock) marker. A graph with no nodes says so in words.
import { Controls, Handle, MarkerType, Position, ReactFlow, type Edge, type Node, type NodeProps } from "@xyflow/react";
import { Lock, Pencil } from "lucide-react";
import { useMemo, type CSSProperties, type ReactNode } from "react";
import { layoutGraph } from "../model/graph-layout";
import { dependencyEdges, HOST_LABEL, type GraphNodeDef, type PromptGraph } from "../model/prompt-graphs";

function Marker({ marker }: { marker: GraphNodeDef["marker"] }): ReactNode {
  if (marker === "editable" || marker === "partly editable")
    return <Pencil className="size-3 text-emerald-600 dark:text-emerald-400" aria-label={marker} role="img" />;
  if (marker === "read-only") return <Lock className="size-3 text-muted-foreground" aria-label={marker} role="img" />;
  return null;
}

interface CardData extends Record<string, unknown> {
  n: GraphNodeDef;
  compact: boolean;
  selected: boolean;
  onSelect: (id: string) => void;
}

function PromptNode({ data }: NodeProps<Node<CardData>>): ReactNode {
  const { n, compact, selected, onSelect } = data;
  const name = `${n.title} (${n.host === "wolf" ? "" : `${HOST_LABEL[n.host]}, `}${n.marker}${n.hubMissing ? ", hub not connected" : ""})`;
  const border = n.host === "hub" ? "border-sky-400/70" : n.host === "wolfd-pi-durable" ? "border-violet-400/70" : "border-border";
  return (
    <>
      <Handle type="target" position={Position.Left} isConnectable={false} style={{ opacity: 0, pointerEvents: "none" }} />
      <div
        role="button"
        tabIndex={0}
        aria-label={name}
        data-testid={`pnode-${n.id}`}
        onClick={() => onSelect(n.id)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect(n.id);
          }
        }}
        className={`nopan flex h-full w-full cursor-pointer flex-col justify-center gap-1 rounded-md border bg-card px-2 text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring ${border} ${selected ? "ring-2 ring-primary" : ""}`}
      >
        {compact ? (
          <div className="flex items-center gap-1.5 text-xs leading-none">
            <span className="min-w-0 flex-1 truncate">{n.title}</span>
            <Marker marker={n.marker} />
          </div>
        ) : (
          <>
            {(n.host !== "wolf" || n.hubMissing || n.marker !== "no prompt") && (
              <div className="flex items-center gap-1.5 text-[10px] leading-none">
                {n.host !== "wolf" && <span className="truncate font-medium">{HOST_LABEL[n.host]}</span>}
                <span className="ml-auto flex shrink-0 items-center gap-1">
                  {n.hubMissing && <span className="text-muted-foreground">hub not connected</span>}
                  <Marker marker={n.marker} />
                </span>
              </div>
            )}
            <div className="line-clamp-2 break-words text-xs leading-4">{n.title}</div>
            {n.sub && <div className="truncate text-[10px] leading-none text-muted-foreground">{n.sub}</div>}
          </>
        )}
      </div>
      <Handle type="source" position={Position.Right} isConnectable={false} style={{ opacity: 0, pointerEvents: "none" }} />
    </>
  );
}
const nodeTypes = { prompt: PromptNode };

const FLOW_STYLE = {
  background: "transparent",
  "--xy-controls-button-background-color-default": "var(--card)",
  "--xy-controls-button-color-default": "var(--foreground)",
  "--xy-controls-button-border-color-default": "var(--border)",
} as CSSProperties;

export function PromptGraphCanvas({
  graph,
  selected,
  onSelect,
  toolbar,
}: {
  graph: PromptGraph;
  selected: string | null;
  onSelect: (id: string) => void;
  toolbar?: ReactNode;
}): ReactNode {
  // The Tools graph has 17+ leaves: one-line nodes and rows level with their group, so it fits the box at a readable scale.
  const compact = graph.key === "tools";
  const size = { width: 176, height: compact ? 26 : 68 };
  const layout = useMemo(
    () => layoutGraph(graph.nodes, dependencyEdges(graph.edges), { nodeWidth: size.width, nodeHeight: size.height, alignToDependents: compact }),
    [graph, compact, size.width, size.height],
  );
  const nodes = useMemo<Node<CardData>[]>(() => {
    const byId = new Map(graph.nodes.map((n) => [n.id, n] as const));
    return layout.nodes.map((p) => ({
      id: p.id,
      type: "prompt",
      position: { x: p.x, y: p.y },
      width: p.width,
      height: p.height,
      data: { n: byId.get(p.id)!, compact, selected: p.id === selected, onSelect },
      draggable: false,
      connectable: false,
      selectable: false,
      focusable: false,
    }));
  }, [layout, graph, compact, selected, onSelect]);
  const edges = useMemo<Edge[]>(
    () =>
      graph.edges.map((e) => ({
        id: `${e.from}->${e.to}`,
        source: e.from,
        target: e.to,
        type: "smoothstep",
        focusable: false,
        selectable: false,
        markerEnd: { type: MarkerType.ArrowClosed, color: "var(--muted-foreground)", width: 14, height: 14 },
        style: { stroke: "var(--muted-foreground)", strokeWidth: 1.5, opacity: 0.6 },
      })),
    [graph],
  );
  // A wolf whose runtime is older than this console does not list some prompts: say so instead of drawing a blank canvas.
  if (graph.nodes.length === 0) {
    return (
      <div className="flex h-full min-w-0 flex-col">
        {toolbar ? (
          <div className="flex min-w-0 items-center p-1" data-testid="graph-toolbar">
            {toolbar}
          </div>
        ) : null}
        <p className="m-auto max-w-sm p-4 text-center text-sm text-muted-foreground" role="status" data-testid="prompt-graph-empty">
          {graph.key === "request"
            ? "This wolf's runtime does not list per-request prompts yet. Update and restart it to see them."
            : `This wolf's runtime does not list any ${graph.title} prompts yet. Update and restart it to see them.`}
        </p>
      </div>
    );
  }
  return (
    <div className="flex h-full min-w-0 flex-col">
      {toolbar ? (
        <div className="flex min-w-0 items-center p-1" data-testid="graph-toolbar">
          {toolbar}
        </div>
      ) : null}
      <div
        className="min-h-0 flex-1 touch-none overflow-hidden rounded-lg border border-border bg-background/60"
        role="group"
        aria-label={`${graph.title} prompt graph`}
        data-testid="prompt-graph"
      >
        <ReactFlow
          key={`${graph.key}:${graph.nodes.length}`}
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          style={FLOW_STYLE}
          fitView
          fitViewOptions={{ padding: 0.08, maxZoom: 1 }}
          minZoom={0.1}
          maxZoom={2}
          nodesDraggable={false}
          nodesConnectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          elementsSelectable={false}
          panOnDrag
          zoomOnPinch
          proOptions={{ hideAttribution: true }}
        >
          <Controls showInteractive={false} position="bottom-right" />
        </ReactFlow>
      </div>
    </div>
  );
}
