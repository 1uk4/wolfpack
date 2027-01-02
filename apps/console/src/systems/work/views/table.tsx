"use client";
// The Work table, as the owner knows it (work-wolfpack-kd6EyX3): initiative groups hold feature rows, which hold task rows, all collapsed to begin
// with. Dependencies among siblings are lanes in a narrow left gutter (core/work/work-connectors); a dependency outside the parent is a "↖ title"
// note on the row. Rows have a fixed height so the lanes line up. Columns: Name, Assignee, Status (stage + progress), Created, Open.
// Ported from components/work/work-view.tsx (class c: imports changed). Data comes from the work service's list query, not a loader of its own.
import { ChevronDown, ChevronRight, ChevronUp, Clock, PanelRightOpen, Repeat, Search } from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useWidth } from "../../../shared/panes/pane-header";
import { QueryView } from "../../../shared/query/query-view";
import { loadOf } from "../../../shared/query/hooks";
import { AssignError, AssigneeCell, MoveMessage, useWorkWrites, type MoveCtx } from "./assign-move";
import { LANE_COLOR, NOTE_H, WORK_ROW_H, WORK_ROW_H_NARROW, groupConnectors, laneKey, lanePath, laneState, rowHeight, rowTops } from "../model/work-connectors";
import { DEFAULT_WORK_SORT, INBOX_KEY, buildWorkTable, nextWorkSort, type Chip, type TableRow, type WorkSort, type WorkSortCol } from "../model/work-table";
import { useApprovals, useWorkList } from "../api";
import { goTo } from "../../../shared/shell/route-seam";
import { readerHash, workLinks } from "../links";
import { IconButton } from "../../../shared/ui/button";
import { GraduateButton } from "./graduate-button";
import { NeedsYouSection } from "../../../shared/shell/needs-you-section";

const CHIP_CLASS: Record<Chip["state"], string> = {
  ready: "border-emerald-400/80 ring-2 ring-emerald-400/70",
  blocked: "border-dashed border-amber-400/80 ring-1 ring-amber-400/50",
  shipped: "border-border/50 text-muted-foreground/60",
  building: "border-sky-500/60",
  plain: "border-border/70",
};

// The 896px in these classes is WIDE; NARROW is read in script, because it changes the row height the lanes are drawn from.
const NARROW = 720;
const COLS = {
  assignee: "w-24 shrink-0 @min-[720px]:w-32",
  status: "w-48 shrink-0 @min-[896px]:w-56",
  created: "w-24 shrink-0 @max-[896px]:hidden",
  open: "flex w-11 shrink-0 justify-end @min-[896px]:w-20",
};
const INDENT_PX = [8, 20, 32] as const;

interface RowCtx {
  expanded: ReadonlySet<string>;
  onToggle: (key: string) => void;
  narrow: boolean;
  /** The group's gutter width (px), added to the indent of the rows below the group row. */
  gutter: number;
  /** Work ids with a request waiting for the owner: they show an "awaiting approval" button. */
  pending: ReadonlySet<string>;
  /** Assign and move writes (absent: read-only). */
  mv?: MoveCtx;
}

/** A row shows its children when it has some and is open (by hand or by search). */
const isOpenRow = (row: TableRow, ctx: Pick<RowCtx, "expanded">): boolean => row.children.length > 0 && (row.autoExpand || ctx.expanded.has(row.key));

function RowTitle({ row, narrow, messaged }: { row: TableRow; narrow: boolean; messaged: boolean }): ReactNode {
  const chip = row.self!;
  return (
    <span className={`block min-w-0 text-[13px] leading-tight ${narrow ? "" : "truncate"}`}>
      <span
        data-testid={`work-chip-${row.id}`}
        data-chip-state={chip.state}
        className={`${narrow ? "block w-fit max-w-full" : "box-decoration-clone"} rounded border bg-muted/30 px-1.5 py-0.5 ${CHIP_CLASS[chip.state]}`}
      >
        {narrow ? <span className={`break-words ${row.loop || messaged ? "line-clamp-1" : "line-clamp-2"}`}>{chip.title}</span> : chip.title}
      </span>
      {row.loop && !(narrow && messaged) ? (
        <span
          data-testid={`work-loop-${row.id}`}
          className={`${narrow ? "flex" : "ml-2 inline-flex"} items-center gap-1 text-xs text-muted-foreground ${row.loop.enabled ? "" : "opacity-60"}`}
        >
          <Repeat aria-hidden="true" className="size-3 shrink-0" />
          <span className={narrow ? "truncate" : undefined}>
            {row.loop.when}
            {row.loop.enabled ? "" : " · paused"}
          </span>
        </span>
      ) : null}
    </span>
  );
}

/** The option a drop on this row would pick for the dragged item: a feature/initiative row by id, the Inbox group for the inbox option. */
function dropOption(row: TableRow, mv: MoveCtx | undefined): { to: string | null } | null {
  if (!mv || mv.dragId === null || mv.dragId === row.id) return null;
  const opts = mv.options(mv.dragId);
  return (row.key === INBOX_KEY ? opts.find((o) => o.inbox) : opts.find((o) => !o.inbox && o.to === row.id)) ?? null;
}

function StatusCell({ row, narrow }: { row: TableRow; narrow: boolean }): ReactNode {
  return (
    <span className={`flex min-w-0 items-center ${narrow ? "gap-1" : `${COLS.status} gap-2`}`}>
      <span
        data-testid={`work-stage-${row.key}`}
        title={row.graduate.show && !row.graduate.ready ? `${row.stageLabel} (not ready to graduate: ${row.graduate.reason})` : row.stageLabel}
        className="truncate text-xs text-muted-foreground"
      >
        {row.stageLabel}
      </span>
      {row.progress ? (
        <span data-testid={`work-progress-${row.key}`} className="shrink-0 whitespace-nowrap text-[11px] tabular-nums text-muted-foreground">
          {narrow && row.stageLabel ? "· " : ""}
          {row.progress.label}
        </span>
      ) : null}
    </span>
  );
}

function LoopsExtra({ group }: { group: NonNullable<TableRow["loopsGroup"]> }): ReactNode {
  return (
    <>
      <span data-testid="work-loops-count" className="min-w-0 truncate text-xs font-normal text-muted-foreground">
        {group.count} {group.count === 1 ? "loop" : "loops"}
      </span>
      <a
        href="#/loops"
        onClick={(e) => e.stopPropagation()}
        className="hit-area-row shrink-0 text-xs font-normal [--hit-h:2rem] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
      >
        Open in Loops
      </a>
    </>
  );
}

function RowView({ row, ctx }: { row: TableRow; ctx: RowCtx }): ReactNode {
  const hasKids = row.children.length > 0;
  const open = isOpenRow(row, ctx);
  const mv = ctx.mv;
  const target = dropOption(row, mv);
  const line = ctx.narrow ? WORK_ROW_H_NARROW : WORK_ROW_H;
  const messaged = !!mv && (mv.messages.has(row.id) || mv.assignErrors.has(row.id));
  const crowded = !!mv && mv.messages.has(row.id) && mv.assignErrors.has(row.id);
  const draggable = !!mv && !!row.id && !mv.moveBusy.has(row.id) && mv.options(row.id).length > 0;
  /** A tap on a row with children expands or collapses it; a row without children opens the item. */
  const activate = (): void => {
    if (hasKids) ctx.onToggle(row.key);
    else if (row.id) goTo(readerHash(new URLSearchParams(window.location.hash.split("?")[1] ?? ""), row.id));
  };
  return (
    <>
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the row click mirrors the Enter/Space handler and tabIndex below; the row holds nested buttons, so it cannot be a button itself */}
      <div
        data-testid={`work-row-${row.key}`}
        data-kind={row.kind}
        data-drop-target={target ? true : undefined}
        draggable={draggable || undefined}
        onDragStart={
          draggable
            ? (e) => {
                e.stopPropagation();
                e.dataTransfer?.setData?.("text/plain", row.id);
                mv!.onDragStart(row.id);
              }
            : undefined
        }
        onDragEnd={draggable ? () => mv!.onDragEnd() : undefined}
        onDragOver={
          target
            ? (e) => {
                e.preventDefault();
                e.stopPropagation();
              }
            : undefined
        }
        onDrop={
          target
            ? (e) => {
                e.preventDefault();
                e.stopPropagation();
                const id = mv!.dragId!;
                mv!.onDragEnd();
                mv!.onMove(id, target.to);
              }
            : undefined
        }
        onClick={hasKids || row.id ? activate : undefined}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
          e.preventDefault();
          activate();
        }}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- focusable only while it acts as a button
        tabIndex={hasKids || row.id ? 0 : undefined}
        aria-expanded={hasKids ? open : undefined}
        style={{ height: rowHeight(row, line), paddingLeft: INDENT_PX[row.depth]! + (row.depth > 0 ? ctx.gutter : 0) }}
        className={`flex flex-col pr-2 @min-[896px]:pr-3 ${target ? "bg-primary/10 outline outline-1 outline-primary" : ""} ${row.graduated ? "opacity-50" : ""} ${row.id ? "cursor-pointer hover:bg-accent/40" : ""}`}
      >
        <div style={{ height: line }} className="flex shrink-0 items-center gap-1">
          {hasKids ? (
            <button
              type="button"
              data-testid={`work-toggle-${row.key}`}
              aria-expanded={open}
              aria-label={`${open ? "Collapse" : "Expand"} ${row.title}`}
              onClick={(e) => {
                e.stopPropagation();
                ctx.onToggle(row.key);
              }}
              className="hit-area-row flex size-6 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"
            >
              {open ? <ChevronDown aria-hidden="true" className="size-3.5" /> : <ChevronRight aria-hidden="true" className="size-3.5" />}
            </button>
          ) : (
            <span className="size-6 shrink-0" />
          )}
          <span className="min-w-0 flex-1">
            <AssignError row={row} ctx={mv} />
            <MoveMessage row={row} ctx={mv} />
            {row.kind === "initiative" ? (
              <span className={`flex min-w-0 items-center gap-x-2 overflow-hidden text-sm font-medium ${row.id ? "" : "text-muted-foreground"}`}>
                <span
                  data-testid="work-initiative-title"
                  className={`min-w-0 max-w-full ${!ctx.narrow || messaged ? "truncate" : "line-clamp-2 break-words"} ${ctx.narrow ? "leading-tight" : ""}`}
                >
                  {row.title}
                </span>
                {row.loopsGroup && !ctx.narrow ? <LoopsExtra group={row.loopsGroup} /> : null}
              </span>
            ) : (
              <RowTitle row={row} narrow={ctx.narrow} messaged={messaged} />
            )}
            {ctx.narrow && !crowded ? (
              <span className="mt-0.5 flex min-w-0 items-center gap-x-2 leading-tight">
                {row.loopsGroup ? <LoopsExtra group={row.loopsGroup} /> : null}
                <StatusCell row={row} narrow />
              </span>
            ) : null}
          </span>
          {row.id && ctx.pending.has(row.id) ? (
            <a
              data-testid="work-awaiting-approval"
              href={workLinks.item(row.id)}
              onClick={(e) => e.stopPropagation()}
              title="A graduate/archive/reassign request is pending; approve it on the item page or in Needs-you"
              aria-label="Awaiting approval"
              className="flex size-11 shrink-0 items-center justify-center whitespace-nowrap rounded-md border border-border/70 px-1 text-[11px] text-muted-foreground hover:text-foreground @min-[896px]:h-8 @min-[896px]:w-auto @min-[896px]:px-1.5"
            >
              <Clock aria-hidden="true" className="size-3 @min-[896px]:hidden" />
              <span className="hidden @min-[896px]:inline">awaiting approval</span>
            </a>
          ) : row.id && row.graduate.show && row.graduate.ready ? (
            <span role="presentation" className="inline-flex shrink-0" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
              <GraduateButton id={row.id} kind={row.kind} testid={`work-graduate-${row.key}`} compact={ctx.narrow} />
            </span>
          ) : null}
          <AssigneeCell row={row} ctx={mv} cls={COLS.assignee} locked={!!row.id && ctx.pending.has(row.id)} />
          {ctx.narrow ? null : <StatusCell row={row} narrow={false} />}
          <span className={`${COLS.created} text-right text-xs tabular-nums text-muted-foreground`}>{row.created}</span>
          <span className={COLS.open}>
            {row.id ? (
              <IconButton
                label={`Open ${row.title}`}
                title="Open"
                data-testid={`work-open-${row.key}`}
                onClick={(e) => {
                  e.stopPropagation();
                  goTo(workLinks.item(row.id!));
                }}
                className="text-muted-foreground hover:text-foreground"
              >
                <PanelRightOpen aria-hidden="true" className="size-3.5" />
              </IconButton>
            ) : null}
          </span>
        </div>
        {row.notes.length > 0 ? (
          <div className="min-w-0 pl-[1.125rem]">
            <div
              data-testid={`work-links-${row.key}`}
              style={{ height: NOTE_H }}
              className="flex min-w-0 items-center gap-x-2 overflow-hidden text-[11px] text-muted-foreground"
            >
              {row.notes.map((n) => (
                <span key={n.id} data-testid={`work-note-${row.id}-${n.id}`} title={`Depends on ${n.title}`} className="min-w-0 max-w-48 shrink truncate">
                  ↖ {n.title}
                </span>
              ))}
            </div>
          </div>
        ) : null}
      </div>
      {open ? row.children.map((c) => <RowView key={c.key} row={c} ctx={ctx} />) : null}
    </>
  );
}

/** One group: its rows plus the gutter SVG with the group's dependency lanes (none while the group is collapsed). */
function GroupView({ group, ctx }: { group: TableRow; ctx: RowCtx }): ReactNode {
  const gc = groupConnectors(group, (r) => isOpenRow(r, ctx));
  const line = ctx.narrow ? WORK_ROW_H_NARROW : WORK_ROW_H;
  const tops = rowTops(gc.rows, line);
  const states = gc.edges.map((e) => laneState(e));
  // Muted lanes first, so a faint lane is never painted under a shared trunk.
  const order = gc.edges.map((_, i) => i).sort((a, b) => ["done", "plain"].indexOf(states[a]!) - ["done", "plain"].indexOf(states[b]!));
  return (
    <div data-testid={`work-group-${group.key}`} className="relative border-b border-border/60">
      {gc.width > 0 ? (
        <svg
          data-testid={`work-lanes-${group.key}`}
          data-lanes={gc.lanes}
          width={gc.width}
          height={tops[tops.length - 1]! + rowHeight(gc.rows[gc.rows.length - 1]!, line)}
          aria-hidden="true"
          className="pointer-events-none absolute left-0 top-0"
        >
          {order.map((i) => {
            const e = gc.edges[i]!;
            const st = states[i]!;
            const p = lanePath(e, gc.lanes, tops, line);
            const color = LANE_COLOR[st];
            return (
              <g
                key={laneKey(e)}
                data-testid={`work-lane-${e.from}-${e.to}`}
                data-lane={e.lane}
                data-lane-state={st}
                stroke={color}
                fill="none"
                strokeWidth={st === "done" ? 1 : 1.5}
              >
                <path d={p.d} />
                <path d={p.head} fill={color} stroke="none" />
              </g>
            );
          })}
        </svg>
      ) : null}
      <RowView row={group} ctx={{ ...ctx, gutter: gc.width }} />
    </div>
  );
}

const HEADERS: { col: WorkSortCol; label: string; cls: string }[] = [
  { col: "name", label: "Name", cls: "flex-1 pl-[1.625rem]" },
  { col: "stage", label: "Status", cls: COLS.status },
  { col: "created", label: "Created", cls: `${COLS.created} justify-end` },
];

const NARROW_HEADER: Partial<Record<WorkSortCol, string>> = { name: "pl-[1.625rem]", stage: "min-w-0 flex-1 pl-3" };

const SELECT = "h-11 rounded-lg border border-border/70 bg-transparent px-2 text-xs md:h-8";

export interface WorkTableProps {
  workspace: string;
  options: { id: string; label: string }[];
  onWorkspace: (id: string) => void;
  /** The table reports its item count to the pane header. */
  onCount?: (n: number | null) => void;
}

/** The toolbar (count, workspace, "Graduated", search) over the sticky header row and the groups. */
export function WorkTable({ workspace, options, onWorkspace, onCount }: WorkTableProps): ReactNode {
  const [showGraduated, setShowGraduated] = useState(false);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<WorkSort>(DEFAULT_WORK_SORT);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  // Always with the graduated ones: an initiative is ready when its features all graduated; the table hides them unless the toggle is on.
  const list = useWorkList(workspace, true);
  const load = loadOf(list);
  const items = load.status === "ready" ? load.data.items : null;
  const table = useMemo(() => (items ? buildWorkTable(items, { showGraduated, query, sort }) : null), [items, showGraduated, query, sort]);
  const approvals = loadOf(useApprovals());
  const pending = useMemo(() => new Set(approvals.status === "ready" ? approvals.data.flatMap((r) => r.workId ?? []) : []), [approvals]);
  const { ctx: mv, toast } = useWorkWrites(items, async () => {
    try {
      await list.refresh();
      return true;
    } catch {
      return false;
    }
  });
  const scroller = useRef<HTMLDivElement>(null);
  const [firstWidth, setFirstWidth] = useState<number | null>(null);
  useLayoutEffect(() => setFirstWidth(scroller.current?.clientWidth || null), []);
  const width = useWidth(scroller) ?? firstWidth;
  const narrow = width !== null && width < NARROW;
  const count = table ? table.count : null;
  useEffect(() => onCount?.(count), [count, onCount]);
  const toggle = (key: string): void =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const chevron = (col: WorkSortCol): ReactNode =>
    sort.col !== col ? null : sort.dir === 1 ? <ChevronUp aria-hidden="true" className="size-3" /> : <ChevronDown aria-hidden="true" className="size-3" />;
  return (
    <div data-testid="work-view" className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-3 py-2">
        <select
          data-testid="work-domain"
          aria-label="Workspace"
          value={workspace}
          onChange={(e) => onWorkspace(e.target.value)}
          className={`${SELECT} shrink-0`}
        >
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label || o.id}
            </option>
          ))}
        </select>
        <label className="flex min-h-11 shrink-0 items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            data-testid="work-show-graduated"
            checked={showGraduated}
            onChange={(e) => setShowGraduated(e.target.checked)}
            className="size-3.5 accent-primary"
          />
          Graduated
        </label>
        <div className="relative min-w-0 flex-1 md:flex-none">
          <Search aria-hidden="true" className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            data-testid="work-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search work…"
            aria-label="Search work"
            spellCheck={false}
            className={`${SELECT} w-full min-w-0 pl-8 md:w-56`}
          />
        </div>
        <NeedsYouSection className="w-full md:ml-auto md:w-44 md:shrink-0" />
      </div>
      <div ref={scroller} className="@container min-h-0 flex-1 overflow-y-auto max-md:pb-[var(--bar-icon-room,0px)]">
        <div
          role="row"
          className="sticky top-0 z-10 flex items-center gap-1 border-b border-border/60 bg-background/80 py-1.5 pl-3 pr-2 @min-[896px]:pr-3 text-[11px] uppercase tracking-widest text-muted-foreground backdrop-blur"
        >
          {HEADERS.map((h) => (
            <Fragment key={h.col}>
              <div
                role="columnheader"
                aria-sort={sort.col === h.col ? (sort.dir === 1 ? "ascending" : "descending") : "none"}
                className={`flex ${narrow ? (NARROW_HEADER[h.col] ?? h.cls) : h.cls}`}
              >
                <button
                  type="button"
                  data-testid={`work-sort-${h.col}`}
                  onClick={() => setSort((cur) => nextWorkSort(cur, h.col))}
                  className="flex min-h-11 items-center gap-1 text-left transition-colors hover:text-foreground"
                >
                  {h.label} {chevron(h.col)}
                </button>
                {h.col === "name" && sort.col === "created" ? (
                  <span
                    data-testid="work-sorted-created"
                    className={narrow ? "sr-only" : "ml-2 hidden items-center gap-1 whitespace-nowrap normal-case @max-[896px]:flex"}
                  >
                    by created, {sort.dir === 1 ? "ascending" : "descending"}
                  </span>
                ) : null}
              </div>
              {h.col === (narrow ? "stage" : "name") ? (
                <span role="columnheader" data-testid="work-header-assignee" className={`${COLS.assignee} normal-case`}>
                  Assignee
                </span>
              ) : null}
            </Fragment>
          ))}
          <span aria-hidden="true" className={COLS.open} />
        </div>
        <QueryView load={load} loadingText="Loading work…" onRetry={list.refresh}>
          {() =>
            table && table.groups.length === 0 ? (
              <p data-testid="work-empty" className="px-4 pt-3 text-sm text-muted-foreground">
                {query.trim() ? "No matching work." : "No work in this workspace."}
              </p>
            ) : (
              <>
                {table?.groups.map((g) => (
                  <GroupView key={g.key} group={g} ctx={{ expanded, onToggle: toggle, gutter: 0, narrow, pending, ...(items ? { mv } : {}) }} />
                ))}
              </>
            )
          }
        </QueryView>
      </div>
      {toast}
    </div>
  );
}
