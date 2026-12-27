"use client";

/**
 * The graph's node search (work-wolfpack-lEQzt0m): the box, and under it a ranked results list
 * (Work, Knowledge, then Archived last). Ranking is pure (searchNodes in kb-graph-model); this
 * file groups the hits into rows and runs the keyboard flow, in the cmdk palette's spirit:
 * the first row is highlighted, ↑↓ move, Enter or a click selects, Esc clears.
 * On a phone the box collapses to an icon; tapping it opens a full-width input with the list as a sheet.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BoxIcon, CheckSquare2Icon, FileTextIcon, FolderIcon, GlobeIcon, SearchIcon, StarIcon, XIcon } from "lucide-react";
import type { KbGraphNode } from "../model/kb-types";
import { searchNodes, stageLabel, workFullId } from "../model/kb-graph-model";
import { wolfColorStyle } from "../model/wolf-color";

const wolfColor = (name: string): string => wolfColorStyle(name)["--wolf-accent"];

/** Rows shown at once; the rest are summarised as "+ N more". */
const MAX_SEARCH_ROWS = 8;

type SearchGroupName = "Work" | "Knowledge" | "Not on graph";

export interface SearchRow {
  /** The graph node id (`work:<id>`, `ent:<id>`, ...). */
  id: string;
  kind: KbGraphNode["kind"];
  workKind?: string;
  title: string;
  /** Knowledge: "domain · section"; Work: the full work id. */
  sub: string;
  stage?: string;
  stageText?: string;
  assignee?: string;
  /** On the canvas now (camera can fly to it); false = open it in the viewer instead. */
  onGraph: boolean;
  /** The full `work-<domain>-<id>` for work rows (what the viewer opens), else null. */
  fullId: string | null;
}

interface SearchGroup {
  name: SearchGroupName;
  rows: SearchRow[];
}

export interface SearchResults {
  groups: SearchGroup[];
  /** Every hit, shown or not. */
  total: number;
  /** The rows actually listed (capped), in display order. */
  shown: SearchRow[];
  /** Hits beyond the cap. */
  more: number;
}

/** Group ranked hits: work (not archived) first, knowledge next, archived work last; display capped at MAX_SEARCH_ROWS. */
export function buildSearchResults(onGraph: readonly KbGraphNode[], offGraph: readonly KbGraphNode[], query: string): SearchResults {
  const sections = new Map<string, string>();
  for (const n of [...onGraph, ...offGraph]) if (n.kind === "section") sections.set(`${n.domain ?? ""}/${n.sectionId ?? n.id.slice(4)}`, n.label);
  const here = new Set(onGraph.map((n) => n.id));
  const seen = new Set<string>();
  const all = [...onGraph, ...offGraph].filter((n) => (seen.has(n.id) ? false : (seen.add(n.id), true)));
  const buckets: Record<SearchGroupName, SearchRow[]> = { Work: [], Knowledge: [], "Not on graph": [] };
  for (const { node } of searchNodes(all, query)) {
    const work = node.kind === "work";
    const row: SearchRow = {
      id: node.id,
      kind: node.kind,
      workKind: node.workKind,
      title: node.label,
      sub: work
        ? (workFullId(node) ?? node.id)
        : [node.domain, node.sectionId ? (sections.get(`${node.domain ?? ""}/${node.sectionId}`) ?? undefined) : undefined].filter(Boolean).join(" · ") ||
          (node.kind === "den-topic" ? `${node.wolf ?? "den"} den` : ""),
      stage: node.stage,
      stageText: work && node.stage ? stageLabel(node.stage, node.workKind, node) : undefined,
      assignee: work ? node.assignee : undefined,
      onGraph: here.has(node.id),
      fullId: workFullId(node),
    };
    // Work that is not on the graph (archived or graduated, whatever its stage) goes last.
    buckets[work ? (!row.onGraph ? "Not on graph" : "Work") : "Knowledge"].push(row);
  }
  const names: SearchGroupName[] = ["Work", "Knowledge", "Not on graph"];
  const total = names.reduce((n, g) => n + buckets[g].length, 0);
  let left = MAX_SEARCH_ROWS;
  const groups: SearchGroup[] = [];
  for (const name of names) {
    const rows = buckets[name].slice(0, left);
    left -= rows.length;
    if (rows.length > 0) groups.push({ name, rows });
  }
  const shown = groups.flatMap((g) => g.rows);
  return { groups, total, shown, more: total - shown.length };
}

/** The title with each query word in bold. */
function highlightTitle(title: string, query: string): React.ReactNode {
  const words = [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))].map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (words.length === 0) return title;
  const parts = title.split(new RegExp(`(${words.join("|")})`, "i"));
  return parts.map((p, i) =>
    i % 2 === 1 ? (
      <b key={i} className="font-bold text-foreground">
        {p}
      </b>
    ) : (
      p
    ),
  );
}

function RowIcon({ row }: { row: SearchRow }) {
  const cls = "size-3.5 shrink-0";
  if (row.kind === "domain") return <GlobeIcon className={cls} />;
  if (row.kind === "section" || row.kind === "factory") return <FolderIcon className={cls} />;
  if (row.kind === "work") return row.workKind === "feature" ? <StarIcon className={cls} /> : <CheckSquare2Icon className={cls} />;
  if (row.kind === "den-topic") return <BoxIcon className={cls} />;
  return <FileTextIcon className={cls} />;
}

function ResultRow({
  row,
  query,
  active,
  id,
  onPick,
  onHover,
}: {
  row: SearchRow;
  query: string;
  active: boolean;
  id: string;
  onPick: () => void;
  onHover: () => void;
}) {
  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus -- the row is picked by the search input's arrow/Enter handler through aria-activedescendant; the row itself is never focused
    <div
      id={id}
      role="option"
      aria-selected={active}
      data-testid="graph-search-row"
      onMouseDown={(e) => e.preventDefault()}
      onClick={onPick}
      onMouseMove={onHover}
      className={`flex min-h-11 cursor-pointer items-center gap-2.5 border-l-2 px-3 py-1.5 md:min-h-0 ${active ? "border-primary bg-accent" : "border-transparent"}`}
    >
      <span className={active ? "text-primary" : "text-muted-foreground"}>
        <RowIcon row={row} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs text-foreground/80">{highlightTitle(row.title, query)}</div>
        <div className="flex items-center gap-1.5 truncate text-[11px] text-muted-foreground">
          <span className="truncate">{row.sub}</span>
          {row.stageText && <span className="rounded border px-1 text-[10px] leading-[15px]">{row.stageText}</span>}
          {row.assignee && (
            <>
              <span className="inline-block size-[7px] shrink-0 rounded-full" style={{ background: wolfColor(row.assignee) }} />
              <span>{row.assignee}</span>
            </>
          )}
        </div>
      </div>
      {active && <span className="text-[11px] text-muted-foreground">↵</span>}
    </div>
  );
}

export function GraphSearch({
  query,
  onQuery,
  nodes,
  extraNodes = [],
  onPick,
  inputRef,
  narrow,
}: {
  query: string;
  onQuery: (v: string) => void;
  /** The nodes on the canvas. */
  nodes: readonly KbGraphNode[];
  /** Searchable but not on the canvas (archived work, work hidden by the Board switch). */
  extraNodes?: readonly KbGraphNode[];
  /** Enter or a click on a row. */
  onPick: (row: SearchRow) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  /** Phone: an icon that opens a full-width input and a sheet. */
  narrow: boolean;
}) {
  const [cursor, setCursor] = useState(0);
  const [open, setOpen] = useState(false); // phone: the input is expanded
  const [focused, setFocused] = useState(false);
  const results = useMemo(() => buildSearchResults(nodes, extraNodes, query), [nodes, extraNodes, query]);
  const trimmed = query.trim();
  useEffect(() => setCursor(0), [query]);
  const listing = trimmed !== "" && (narrow ? open : focused);
  const rootRef = useRef<HTMLDivElement>(null);

  const clear = () => {
    onQuery("");
    if (narrow) setOpen(false);
  };
  const pick = (row: SearchRow | undefined) => {
    if (!row) return;
    onPick(row);
    inputRef.current?.blur();
    setFocused(false);
    if (narrow) setOpen(false);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (results.shown.length === 0) return;
      e.preventDefault();
      setCursor((c) => (c + (e.key === "ArrowDown" ? 1 : -1) + results.shown.length) % results.shown.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(results.shown[cursor]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      clear();
    }
  };
  // ⌘F on a phone-sized window opens the input too.
  useEffect(() => {
    if (!narrow) return;
    const onFind = () => setOpen(true);
    window.addEventListener("wolfpack:kbd-find", onFind);
    return () => window.removeEventListener("wolfpack:kbd-find", onFind);
  }, [narrow]);
  useEffect(() => {
    if (narrow && open) inputRef.current?.focus();
  }, [narrow, open, inputRef]);

  if (narrow && !open) {
    return (
      <button
        type="button"
        aria-label="Search nodes"
        onClick={() => setOpen(true)}
        className="hit-area graph-chrome-fade-in flex size-9 items-center justify-center rounded-xl border bg-card/85 shadow-lg backdrop-blur hover:bg-accent"
      >
        <SearchIcon className="size-4" />
      </button>
    );
  }

  let flat = -1;
  const list = listing && (
    <div
      role="listbox"
      aria-label="Search results"
      data-testid="graph-search-results"
      className={`overflow-hidden border bg-card shadow-2xl ${narrow ? "fixed inset-x-0 top-[52px] z-[61] border-x-0" : "absolute right-0 top-[calc(100%+6px)] z-50 w-[360px] max-w-[calc(100vw-1.5rem)] rounded-lg"}`}
    >
      {results.total === 0 ? (
        <div className="px-4 py-5 text-center">
          <div className="text-[13px]">No matches for &lsquo;{trimmed}&rsquo;</div>
          <div className="mt-1 text-xs text-muted-foreground">Try fewer words</div>
        </div>
      ) : (
        <div className={narrow ? "max-h-[calc(var(--dvh)-8rem)] overflow-y-auto" : ""}>
          {results.groups.map((g, gi) => (
            <div key={g.name}>
              <div className="flex justify-between px-3 pb-1 pt-2 text-[10.5px] uppercase tracking-wider text-muted-foreground">
                <span>{g.name}</span>
                {gi === 0 && <span>{results.total} results</span>}
              </div>
              {g.rows.map((row) => {
                flat++;
                const at = flat;
                return (
                  <ResultRow
                    key={row.id}
                    id={`graph-search-row-${at}`}
                    row={row}
                    query={query}
                    active={at === cursor}
                    onPick={() => pick(row)}
                    onHover={() => setCursor(at)}
                  />
                );
              })}
            </div>
          ))}
          {results.more > 0 && <div className="px-3 py-1.5 text-[11px] text-muted-foreground">+ {results.more} more</div>}
        </div>
      )}
      <div className="flex justify-between border-t bg-muted/40 px-3 py-1.5 text-[11px] text-muted-foreground">
        <span>{narrow ? null : results.total === 0 ? "esc to clear" : "↑↓ to move · ↵ to go · esc to clear"}</span>
        <span>
          {results.total} {results.total === 1 ? "result" : "results"}
        </span>
      </div>
    </div>
  );

  const bar = (
    <div ref={rootRef} className={narrow ? "fixed inset-x-0 top-0 z-[61] border-b bg-background px-2.5 py-2" : "relative"}>
      <div className="relative">
        <SearchIcon className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={onKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            if (narrow && trimmed === "") setOpen(false);
          }}
          role="combobox"
          aria-expanded={!!listing}
          aria-controls="graph-search-results"
          aria-activedescendant={listing && results.shown.length > 0 ? `graph-search-row-${cursor}` : undefined}
          placeholder="Search nodes…"
          aria-label="Search nodes"
          spellCheck={false}
          className={`w-full rounded-lg border bg-background pl-8 pr-7 outline-none placeholder:text-muted-foreground focus:border-ring ${narrow ? "h-[34px] text-sm" : "h-7 text-xs"}`}
        />
        {(trimmed !== "" || narrow) && (
          <button
            type="button"
            aria-label="Clear search"
            onMouseDown={(e) => e.preventDefault()}
            onClick={clear}
            className="hit-area absolute right-1.5 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded-full bg-muted text-muted-foreground hover:text-foreground"
          >
            <XIcon className="size-3" />
          </button>
        )}
      </div>
      {list}
    </div>
  );
  // Phone: render through a portal so z-[61] counts against the page, not the floating chrome's z-10 stacking context.
  return narrow && typeof document !== "undefined" ? createPortal(bar, document.body) : bar;
}
