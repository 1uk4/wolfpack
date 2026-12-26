"use client";
// The feature's task graph (WK-08), drawn by React Flow: HTML cards (titles wrap and clamp), real edges, pan and pinch-zoom, over the pure placement
// in model/task-graph-layout. Shipped = muted + check; building = sky border + dot; ready = normal; blocked = dashed; archived = faded.
// GAP (F17f): the old node panel (assignee, the wolves' threads on the task, the Record's last lines) needs per-wolf thread lists and a cross-wolf
// Record read; selecting a node opens the task in the reader instead, which has the Record and the log.
import { Controls, Handle, MarkerType, Position, ReactFlow, type Edge, type Node, type NodeProps } from "@xyflow/react";
import { Check } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { layoutTaskGraph } from "../model/task-graph-layout";
import type { TaskGraphModel, TaskNode, TaskStatus } from "../model/task-graph";

type GraphModel = Extract<TaskGraphModel, { kind: "graph" }>;

const STATUS_LABEL: Record<TaskStatus, string> = { shipped: "Shipped", building: "In build", ready: "Ready", blocked: "Blocked", archived: "Archived" };
const CARD: Record<TaskStatus, string> = {
  shipped: "border-emerald-500/50 bg-emerald-500/10 text-muted-foreground",
  building: "border-sky-400 bg-card text-foreground",
  ready: "border-foreground/40 bg-card text-foreground",
  blocked: "border-dashed border-border bg-card/60 text-muted-foreground",
  archived: "border-border bg-card/40 text-muted-foreground opacity-50",
};
const DOT: Record<TaskStatus, string> = {
  shipped: "bg-emerald-500",
  building: "bg-sky-400",
  ready: "bg-foreground/60",
  blocked: "border border-muted-foreground/60",
  archived: "bg-muted-foreground/30",
};

export interface TaskNodeView {
  id: string;
  title: string;
  status: TaskStatus;
  statusLabel: string;
  kind: string;
  ariaLabel: string;
  cardClass: string;
  dotClass: string;
}

/** Everything a card shows, derived (pure). */
export function taskNodeView(n: Pick<TaskNode, "id" | "title" | "kind" | "status">, selected = false): TaskNodeView {
  const statusLabel = STATUS_LABEL[n.status];
  return {
    id: n.id,
    title: n.title,
    status: n.status,
    statusLabel,
    kind: n.kind,
    ariaLabel: `${n.title} (${statusLabel.toLowerCase()})`,
    cardClass: `${CARD[n.status]}${selected ? " ring-2 ring-primary" : ""}`,
    dotClass: DOT[n.status],
  };
}

interface CardData extends Record<string, unknown> {
  view: TaskNodeView;
  onSelect?: (id: string) => void;
}

/** One task card (also rendered alone in tests). */
export function TaskCard({ view, onSelect }: { view: TaskNodeView; onSelect?: (id: string) => void }): ReactNode {
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- role=button and tabIndex are set whenever onSelect is
    <div
      data-testid={`task-node-${view.id}`}
      data-status={view.status}
      className={`nopan pointer-events-auto flex h-full w-full flex-col gap-1.5 rounded-lg border px-3 py-3 font-sans outline-none focus-visible:ring-2 focus-visible:ring-ring ${onSelect ? "cursor-pointer" : ""} ${view.cardClass}`}
      role={onSelect ? "button" : undefined}
      tabIndex={onSelect ? 0 : undefined}
      aria-label={onSelect ? view.ariaLabel : undefined}
      onClick={
        onSelect
          ? (e) => {
              e.stopPropagation();
              onSelect(view.id);
            }
          : undefined
      }
      onKeyDown={
        onSelect
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                e.stopPropagation();
                onSelect(view.id);
              }
            }
          : undefined
      }
    >
      <div className="flex h-5 items-center gap-1.5 text-[11px] leading-none">
        {view.status === "shipped" ? (
          <Check className="size-3.5 shrink-0" aria-hidden="true" data-check="true" />
        ) : (
          <span className={`size-2 shrink-0 rounded-full ${view.dotClass}`} aria-hidden="true" />
        )}
        <span className="font-medium">{view.statusLabel}</span>
        <span className="ml-auto text-muted-foreground/70">{view.kind}</span>
      </div>
      <div className="line-clamp-3 break-words text-[13px] leading-[18px]" title={view.title}>
        {view.title}
      </div>
    </div>
  );
}

function TaskFlowNode({ data }: NodeProps<Node<CardData>>): ReactNode {
  return (
    <>
      <Handle type="target" position={Position.Top} isConnectable={false} style={{ opacity: 0, pointerEvents: "none" }} />
      <TaskCard view={data.view} onSelect={data.onSelect} />
      <Handle type="source" position={Position.Bottom} isConnectable={false} style={{ opacity: 0, pointerEvents: "none" }} />
    </>
  );
}
const nodeTypes = { task: TaskFlowNode };

/** React Flow's chrome follows the console tokens. */
const FLOW_STYLE = {
  background: "transparent",
  "--xy-controls-button-background-color-default": "var(--card)",
  "--xy-controls-button-background-color-hover-default": "var(--accent)",
  "--xy-controls-button-color-default": "var(--foreground)",
  "--xy-controls-button-color-hover-default": "var(--foreground)",
  "--xy-controls-button-border-color-default": "var(--border)",
  "--xy-attribution-background-color-default": "transparent",
} as CSSProperties;

const NODE_W = 220;
const MAX_H = 480;

/** The progress bar: shipped and in-build shares of the visible tasks. */
export function ProgressBar({ model }: { model: GraphModel }): ReactNode {
  const live = model.nodes.filter((n) => n.status !== "archived");
  const pct = (s: TaskStatus): number => (live.length === 0 ? 0 : Math.round((live.filter((n) => n.status === s).length / live.length) * 100));
  return (
    <div className="flex items-center gap-3" data-testid="work-progress">
      <div
        className="flex h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct("shipped")}
        aria-label={`${model.progress.shipped} of ${model.progress.total} shipped`}
      >
        <div className="bg-emerald-500" style={{ width: `${pct("shipped")}%` }} />
        <div className="bg-sky-400" style={{ width: `${pct("building")}%` }} />
      </div>
      <span className="shrink-0 text-xs text-muted-foreground" data-testid="task-graph-progress">
        {model.label}
      </span>
    </div>
  );
}

export function TaskGraph({ model, selectedId, onSelect }: { model: GraphModel; selectedId: string | null; onSelect: (id: string) => void }): ReactNode {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  useEffect(() => {
    const el = wrap.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    setWidth(el.clientWidth || 600);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth || 600));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const layout = useMemo(() => layoutTaskGraph(model.nodes, model.edges, { nodeWidth: NODE_W, maxWidth: width - 32 }), [model.nodes, model.edges, width]);
  const nodes = useMemo<Node<CardData>[]>(() => {
    const byId = new Map(model.nodes.map((n) => [n.id, n] as const));
    return layout.nodes.map((p) => ({
      id: p.id,
      type: "task",
      position: { x: p.x, y: p.y },
      width: p.w,
      height: p.h,
      data: { view: taskNodeView(byId.get(p.id)!, p.id === selectedId), onSelect },
      draggable: false,
      connectable: false,
      selectable: false,
      focusable: false,
    }));
  }, [layout, model.nodes, onSelect, selectedId]);
  const edges = useMemo<Edge[]>(() => {
    const status = new Map(model.nodes.map((n) => [n.id, n.status] as const));
    return model.edges.map((e) => {
      const live = status.get(e.to) === "building" || status.get(e.to) === "ready";
      const color = live ? "var(--foreground)" : "var(--muted-foreground)";
      const dim = status.get(e.from) === "archived" || status.get(e.to) === "archived";
      return {
        id: `${e.from}->${e.to}`,
        source: e.from,
        target: e.to,
        type: "smoothstep",
        focusable: false,
        selectable: false,
        markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
        style: { stroke: color, strokeWidth: 1.5, opacity: dim ? 0.3 : live ? 0.85 : 0.55 },
      };
    });
  }, [model.nodes, model.edges]);
  const height = Math.min(MAX_H, Math.max(160, layout.height + 32));
  return (
    <div
      ref={wrap}
      style={{ height }}
      className="w-full touch-none overflow-hidden rounded-lg border border-border bg-background/60"
      role="group"
      aria-label={`Task graph: ${model.featureTitle}, ${model.label}`}
      data-testid="work-graph"
    >
      <ReactFlow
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
        <Controls showInteractive={false} position="bottom-right" className="max-md:hidden" />
      </ReactFlow>
    </div>
  );
}
