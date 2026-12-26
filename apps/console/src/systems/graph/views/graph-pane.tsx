"use client";
/**
 * The graph's docked side pane: the detail view of the selected node. Docked to the right edge of the graph, resizable by dragging its left
 * edge (width remembered per device), closed with Esc, the close button or deselecting. The facts come at once from the graph payload (the
 * card); a work item's plan, Record, log and tasks and an entry's body are read when the node changes, through the graph's own hooks.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { XIcon } from "lucide-react";
import { KbMarkdown } from "../../../shared/ui/kb-markdown";
import { useKbEntry, useWorkRecord, type WorkRecordView } from "../hooks";
import { workFullId } from "../model/kb-graph-model";
import type { NodeCard } from "../model/kb-graph-model";
import { GRAPH_PANE_WIDTH_KEY, clampPaneWidth, paneWork, parsePaneWidth } from "../model/graph-pane";
import { redactCard } from "../model/privacy";
import { graduateState } from "../model/graduate";
import { CardFacts, KIND_LABEL, LinkList } from "./graph-card";
import { GraduateButton } from "./graduate-button";
import { RouteNav, type RouteNavModel } from "./graph-route-nav";

const SECTION = "mt-4 border-t border-border pt-3";
const HEADING = "mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground";
const BTN = "inline-flex min-h-11 items-center rounded-lg border border-border px-3 py-1 text-xs font-medium transition-colors hover:bg-accent md:min-h-0";

function Md({ children }: { children: string }) {
  return (
    <div className="text-sm">
      <KbMarkdown text={children} />
    </div>
  );
}

function Block({ name, title, children }: { name: string; title: string; children: ReactNode }) {
  return (
    <section className={SECTION} data-section={name}>
      <div className={HEADING}>{title}</div>
      {children}
    </section>
  );
}

/** Graduate, or why not, from the record in hand. A loose task or issue reads its parent to know whether it sits in a container (the Inbox). */
function GraduateRow({ item }: { item: WorkRecordView }) {
  const unit = item.partOf ? !["feature", "initiative"].includes(item.kind) : false;
  const parent = useWorkRecord(unit ? item.partOf! : null);
  const parentInfo = unit ? (parent.data ? { container: parent.data.container } : undefined) : null;
  if (parentInfo === undefined && !parent.error) return null;
  const kids = item.children ? item.children.map((c) => ({ ...c, graduated: c.archived === true })) : null;
  const g = graduateState({ kind: item.kind, stage: item.stage, container: item.container, archived: item.archived }, kids, parentInfo ?? { container: false });
  if (!g.show) return null;
  return (
    <div className="mt-3">
      {g.ready ? (
        <GraduateButton key={item.id} id={item.id} />
      ) : (
        <span data-testid="pane-graduate-reason" className="text-[11px] text-muted-foreground">
          Not ready to graduate: {g.reason}
        </span>
      )}
    </div>
  );
}

/** What the pane reads for a work node: the record. */
function WorkDetails({ id, onSelectNode }: { id: string; onSelectNode: (id: string) => void }) {
  const q = useWorkRecord(id);
  if (q.error && !q.data)
    return (
      <p className={`${SECTION} text-xs text-muted-foreground`} role="status" data-testid="pane-error">
        {q.error.message}
      </p>
    );
  if (!q.data)
    return (
      <p className={`${SECTION} text-xs text-muted-foreground`} data-testid="pane-loading">
        Loading…
      </p>
    );
  const work = paneWork(q.data);
  return (
    <>
      <GraduateRow item={q.data} />
      {work.successCriteria && (
        <Block name="success-criteria" title="Done when">
          <Md>{work.successCriteria}</Md>
        </Block>
      )}
      {work.document && (
        <Block name="document" title="Document">
          <Md>{work.document}</Md>
        </Block>
      )}
      {work.record && (
        <Block name="record" title="Record">
          <Md>{work.record}</Md>
        </Block>
      )}
      {work.log.length > 0 && (
        <Block name="log" title="Recent log">
          <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
            {work.log.map((l, i) => (
              <li key={`${i}:${l}`} data-log-entry>
                <KbMarkdown text={l} />
              </li>
            ))}
          </ul>
        </Block>
      )}
      {work.tasks.length > 0 && (
        <Block name="tasks" title={`Tasks${work.truncated ? " (first 200)" : ""}`}>
          <div className="flex flex-col gap-0.5">
            {work.tasks.map((t) => (
              <button
                key={t.id}
                type="button"
                data-task={t.id}
                onClick={() => onSelectNode(`work:${t.id}`)}
                className="flex min-h-11 min-w-0 items-baseline gap-2 rounded-md px-2 py-1 text-left text-sm transition-colors hover:bg-accent md:min-h-0"
              >
                <span className="min-w-0 flex-1 truncate">{t.title || t.id}</span>
                <span className="shrink-0 text-[11px] text-muted-foreground">{t.stage.replace(/_/g, " ")}</span>
              </button>
            ))}
          </div>
        </Block>
      )}
    </>
  );
}

/** What the pane reads for an entry node: its body. */
function EntryDetails({ id }: { id: string }) {
  const q = useKbEntry(id);
  if (q.error && !q.data)
    return (
      <p className={`${SECTION} text-xs text-muted-foreground`} role="status" data-testid="pane-error">
        {q.error.message}
      </p>
    );
  if (!q.data)
    return (
      <p className={`${SECTION} text-xs text-muted-foreground`} data-testid="pane-loading">
        Loading…
      </p>
    );
  return (
    <div className={`${SECTION} text-sm`} data-section="entry">
      <KbMarkdown text={q.data.body} />
    </div>
  );
}

function usePaneWidth(): [number, (w: number, persist?: boolean) => void] {
  const [width, setWidth] = useState(() => {
    try {
      return clampPaneWidth(parsePaneWidth(localStorage.getItem(GRAPH_PANE_WIDTH_KEY)), window.innerWidth);
    } catch {
      return parsePaneWidth(null);
    }
  });
  const set = (w: number, persist = false) => {
    const next = clampPaneWidth(w, typeof window === "undefined" ? undefined : window.innerWidth);
    setWidth(next);
    if (!persist) return;
    try {
      localStorage.setItem(GRAPH_PANE_WIDTH_KEY, String(next));
    } catch {
      // storage blocked: the width just isn't remembered
    }
  };
  return [width, set];
}

/** Esc belongs to a field while one is being typed in. */
function isEditableTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable === true);
}

export interface GraphPaneProps {
  /** The node whose details show. */
  card: NodeCard;
  /** Private view: titles, summary, links and page bodies are hidden; kind, stage and counts stay. */
  privateView?: boolean;
  onClose: () => void;
  onFocus: (ids: string[]) => void;
  onSelectNode: (id: string) => void;
  /** A hash route (the node's page). */
  onOpen: (href: string) => void;
  /** The selected work item's route stepper (the card above shows the cursor's node). */
  routeNav?: RouteNavModel | null;
  /** The pane opened or changed width: the canvas beside it just resized. */
  onLayout?: () => void;
}

export function GraphPane({ card: realCard, privateView = false, routeNav, onClose, onFocus, onSelectNode, onOpen, onLayout }: GraphPaneProps) {
  const [width, setWidth] = usePaneWidth();
  const card = useMemo(() => redactCard(realCard, privateView), [realCard, privateView]);
  const onLayoutRef = useRef(onLayout);
  onLayoutRef.current = onLayout;
  useEffect(() => {
    onLayoutRef.current?.();
  }, [width]);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isEditableTarget(e.target)) return;
      e.preventDefault();
      onCloseRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    let latest = startW;
    const move = (ev: Event) => {
      latest = clampPaneWidth(startW + (startX - (ev as PointerEvent).clientX), window.innerWidth);
      setWidth(latest);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      setWidth(latest, true);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  const workId = realCard.kind === "work" ? workFullId({ id: realCard.id, domain: realCard.domain?.name }) : null;
  const entryId = realCard.kind === "entry" ? realCard.id.slice("ent:".length) : null;
  return (
    <aside
      data-testid="graph-pane"
      data-kind={card.kind}
      data-node={card.id}
      style={{ width }}
      className="absolute inset-y-0 right-0 z-20 flex max-w-full flex-col border-l border-border bg-card text-left shadow-xl md:relative md:shrink-0 md:shadow-none"
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize pane"
        data-testid="pane-resize"
        onPointerDown={startResize}
        className="absolute inset-y-0 -left-1 z-10 hidden w-2 cursor-col-resize touch-none transition-colors hover:bg-ring/40 md:block"
      />
      <div className="flex items-start gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{KIND_LABEL[card.kind]}</div>
          {card.title !== "" && (
            <div className="mt-0.5 text-sm font-medium leading-snug" data-testid="pane-title">
              {card.title}
            </div>
          )}
        </div>
        <button
          type="button"
          aria-label="Close"
          data-testid="pane-close"
          onClick={onClose}
          className="flex size-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:size-8"
        >
          <XIcon className="size-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3" data-testid="pane-body">
        {card.summary && <div className="mb-3 text-xs leading-relaxed text-muted-foreground">{card.summary}</div>}
        <CardFacts card={card} />
        {(card.openHref || card.focusIds) && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {card.openHref && (
              <button type="button" className={BTN} data-testid="pane-open" onClick={() => onOpen(card.openHref!)}>
                Open page
              </button>
            )}
            {card.focusIds && (
              <button type="button" onClick={() => onFocus(card.focusIds!)} className={BTN}>
                Focus
              </button>
            )}
          </div>
        )}
        {routeNav && !privateView && <RouteNav nav={routeNav} />}
        {card.parent && <LinkList title="Part of" links={[card.parent]} onSelectNode={onSelectNode} />}
        <LinkList title="Depends on" links={card.dependencies} onSelectNode={onSelectNode} />
        {privateView && (
          <p className={`${SECTION} text-xs text-muted-foreground`} data-testid="pane-private">
            Hidden in private view.
          </p>
        )}
        {!privateView && workId && <WorkDetails key={workId} id={workId} onSelectNode={onSelectNode} />}
        {!privateView && entryId && <EntryDetails key={entryId} id={entryId} />}
      </div>
    </aside>
  );
}
