"use client";

import { useState, type ComponentType, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { BrailleSpinner } from "../../../shared/ui/braille-spinner";
import { Shimmer } from "../../../shared/ui/shimmer";
import { summarizeGroup, toolLabel, type ToolEntry } from "../model/tool-rows";
import type { ViewPart } from "../model/view-types";
import { parseHandoffResult } from "../model/handoff";
import { HandoffCard } from "./cards/handoff-card";

/** What a result-card renderer receives: the settled tool part. */
export interface ArtifactPartProps {
  part: ViewPart;
}

/**
 * One tool call as a compact row: name, one-line argument summary, status.
 * Collapsed by default; expands to the result (truncated, "show more").
 * A quiet <details> one-liner, data-driven by a ToolEntry so a live turn and a
 * reloaded history render identically.
 */
const PREVIEW_LINES = 12;
const PREVIEW_CHARS = 1200;

export function truncateResult(text: string): { shown: string; truncated: boolean } {
  const lines = text.split("\n");
  let shown = lines.slice(0, PREVIEW_LINES).join("\n");
  if (shown.length > PREVIEW_CHARS) shown = shown.slice(0, PREVIEW_CHARS);
  return { shown, truncated: shown.length < text.length };
}

const STATUS_LABEL = { running: "running", done: "done", error: "error", pending: "no result" } as const;

export function ToolRow({
  entry,
  artifact,
  open,
  onOpenChange,
  threadId,
}: {
  entry: ToolEntry;
  /** Controlled expand state (lifted by the thread so it survives a row becoming part of a group). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  threadId?: string;
  /** A registered artifact renderer for this tool + its view part: it IS the expanded content (settled calls only). */
  artifact?: { Renderer: ComponentType<ArtifactPartProps>; part: ArtifactPartProps["part"] };
}) {
  const [full, setFull] = useState(false);
  const handoff = parseHandoffResult(entry);
  if (handoff) return <HandoffCard handoff={handoff} threadId={threadId} />;
  const failed = entry.status === "error";
  const label = toolLabel(entry.name, entry.status) ?? entry.name;
  const result = entry.result ?? "";
  const { shown, truncated } = truncateResult(result);
  return (
    <details
      data-testid="tool-row"
      data-tool={entry.name}
      data-status={entry.status}
      open={open}
      onToggle={onOpenChange && ((e) => onOpenChange(e.currentTarget.open))}
      className="group my-0.5 w-full min-w-0 max-w-2xl select-none"
    >
      <summary className="relative flex min-h-7 min-w-0 cursor-pointer list-none items-center gap-2 py-0.5 text-xs md:min-h-0 md:py-0.5 before:absolute before:inset-x-0 before:top-1/2 before:h-[var(--hit)] before:-translate-y-1/2 before:content-[''] md:before:hidden text-muted-foreground [&::-webkit-details-marker]:hidden">
        {entry.status === "running" && <BrailleSpinner label={`${entry.name} — running`} />}
        {entry.status === "running" ? (
          <Shimmer duration={1} className="shrink-0 whitespace-nowrap text-xs font-medium uppercase tracking-wide">
            {label}
          </Shimmer>
        ) : (
          <span className={`shrink-0 whitespace-nowrap font-medium uppercase tracking-wide ${failed ? "text-red-600 dark:text-red-400" : ""}`}>{label}</span>
        )}
        {entry.summary && <span className="min-w-0 flex-1 truncate font-mono text-[11px]">{entry.summary}</span>}
        <span data-testid="tool-row-status" className={`ml-auto shrink-0 ${failed ? "text-red-600 dark:text-red-400" : "opacity-60"}`}>
          {STATUS_LABEL[entry.status]}
        </span>
        <ChevronRight className="size-3 shrink-0 opacity-50 transition-transform group-open:rotate-90" />
      </summary>
      <div className="mt-2 rounded-xl border bg-card p-3 text-xs">
        {entry.command && (
          <pre
            data-testid="tool-row-command"
            className="select-text mb-2 max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed"
          >
            {entry.command}
          </pre>
        )}
        {artifact && (entry.status === "done" || entry.status === "error") ? (
          <artifact.Renderer part={artifact.part} />
        ) : entry.status === "running" || entry.status === "pending" ? (
          <div className="italic text-muted-foreground">{entry.status === "running" ? "running…" : "no result recorded"}</div>
        ) : (
          <>
            <div className="mb-1 font-medium uppercase tracking-wide text-muted-foreground">{failed ? "Error" : "Output"}</div>
            <pre
              data-testid="tool-row-output"
              className={`select-text max-h-96 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed ${failed ? "text-red-600 dark:text-red-400" : ""}`}
            >
              {full ? result : shown || "(empty)"}
            </pre>
            {truncated && !full && (
              <button type="button" onClick={() => setFull(true)} className="mt-1 inline-flex min-h-11 items-center px-1 text-[11px] underline">
                show more
              </button>
            )}
          </>
        )}
      </div>
    </details>
  );
}

/**
 * A run of consecutive calls as ONE collapsed line: per-name counts, the latest
 * (or running) call's summary, the overall status. Expands to the individual rows.
 */
export function ToolGroup({
  entries,
  children,
  open,
  onOpenChange,
}: {
  entries: readonly ToolEntry[];
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const { counts, latest, status, errors } = summarizeGroup(entries);
  const failed = status === "error";
  return (
    <details
      data-testid="tool-group"
      data-status={status}
      open={open}
      onToggle={onOpenChange && ((e) => onOpenChange(e.currentTarget.open))}
      className="group my-0.5 w-full min-w-0 max-w-2xl select-none"
    >
      <summary className="relative flex min-h-7 min-w-0 cursor-pointer list-none items-center gap-2 py-0.5 text-xs md:min-h-0 md:py-0.5 before:absolute before:inset-x-0 before:top-1/2 before:h-[var(--hit)] before:-translate-y-1/2 before:content-[''] md:before:hidden text-muted-foreground [&::-webkit-details-marker]:hidden">
        {status === "running" && <BrailleSpinner label="tools — running" />}
        <span
          data-testid="tool-group-counts"
          className={`shrink-0 whitespace-nowrap font-medium uppercase tracking-wide ${failed ? "text-red-600 dark:text-red-400" : ""}`}
        >
          {counts.map((c) => (c.count > 1 ? `${c.name} ×${c.count}` : c.name)).join(" · ")}
        </span>
        {latest.summary && <span className="min-w-0 flex-1 truncate font-mono text-[11px]">{latest.summary}</span>}
        <span data-testid="tool-group-status" className={`ml-auto shrink-0 ${failed ? "text-red-600 dark:text-red-400" : "opacity-60"}`}>
          {STATUS_LABEL[status]}
          {errors > 0 && status !== "error" && ` · ${errors} error`}
        </span>
        <ChevronRight className="size-3 shrink-0 opacity-50 transition-transform group-open:rotate-90" />
      </summary>
      <div className="mt-0.5 min-w-0 pl-3">{children}</div>
    </details>
  );
}
