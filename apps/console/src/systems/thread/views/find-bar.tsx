"use client";
import { useEffect } from "react";
import type { ReactNode, RefObject } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { pushEscLayer } from "../../../shared/ui/dismiss";

export interface FindBarProps {
  query: string;
  onQuery(q: string): void;
  /** Matches in the loaded messages, and the position of the current one (-1: none). */
  count: number;
  index: number;
  onStep(dir: 1 | -1): void;
  onClose(): void;
  inputRef: RefObject<HTMLInputElement | null>;
}

const btn =
  "flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent";

/**
 * The find row under the thread header: in the page flow, so it never covers the header or the composer, and it moves with
 * the keyboard because the page is sized from the visible viewport. Esc closes it unless a layer above it is open.
 */
export function FindBar({ query, onQuery, count, index, onStep, onClose, inputRef }: FindBarProps): ReactNode {
  useEffect(() => pushEscLayer(onClose), [onClose]);
  const label = query === "" ? "" : count === 0 ? "No matches" : `${index + 1} of ${count}`;
  return (
    <div role="search" data-testid="find-bar" className="flex shrink-0 items-center gap-1 border-b border-border bg-card px-2">
      <Search className="ml-2 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <input
        ref={inputRef}
        type="text"
        value={query}
        aria-label="Find in this thread"
        placeholder="Find in thread"
        autoComplete="off"
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onStep(e.shiftKey ? -1 : 1);
          }
        }}
        className="min-h-11 min-w-0 flex-1 bg-transparent px-2 text-base outline-none placeholder:text-muted-foreground md:text-sm"
      />
      <span role="status" aria-live="polite" data-testid="find-count" className="shrink-0 text-xs tabular-nums text-muted-foreground">
        {label}
      </span>
      <button type="button" aria-label="Previous match" disabled={count === 0} onClick={() => onStep(-1)} className={btn}>
        <ChevronUp className="size-5" aria-hidden="true" />
      </button>
      <button type="button" aria-label="Next match" disabled={count === 0} onClick={() => onStep(1)} className={btn}>
        <ChevronDown className="size-5" aria-hidden="true" />
      </button>
      <button type="button" aria-label="Close find" onClick={onClose} className={btn}>
        <X className="size-5" aria-hidden="true" />
      </button>
    </div>
  );
}
