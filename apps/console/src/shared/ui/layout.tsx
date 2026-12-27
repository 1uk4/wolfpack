"use client";
// Page, section and row primitives. Full width by default; only long reading text is capped (`reading`, about 72ch). Rule 1, 3, 4 of the design guide.
import { ChevronDown, ChevronRight } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { cn } from "./cn";

/** The outer frame of a page: fills the pane. */
export function Page({ className, children }: { className?: string; children: ReactNode }): ReactNode {
  return <div className={cn("flex w-full min-w-0 flex-col", className)}>{children}</div>;
}

/** The page's content area with the standard padding. `reading` caps it for long text. */
export function PageBody({ reading = false, className, children }: { reading?: boolean; className?: string; children: ReactNode }): ReactNode {
  return <div className={cn("flex w-full min-w-0 flex-col gap-6 p-4 md:p-6", reading && "max-w-[72ch]", className)}>{children}</div>;
}

/** A heading plus rows. */
export function Section({
  title,
  actions,
  className,
  bodyClassName,
  card = false,
  icon: Icon,
  children,
}: {
  title: string;
  actions?: ReactNode;
  className?: string;
  bodyClassName?: string;
  /** The graph-panel card: hairline border, small uppercase title, optional icon. */ card?: boolean;
  icon?: ComponentType<{ className?: string }>;
  children: ReactNode;
}): ReactNode {
  if (card) {
    return (
      <div data-section={title} className={cn("flex flex-col rounded-[10px] border border-border/60 bg-background/40 px-2.5 py-2", className)}>
        <span className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
          {Icon && <Icon className="size-3.5" />}
          {title}
        </span>
        {children}
      </div>
    );
  }
  return (
    <section aria-label={title} className={cn("flex flex-col gap-2", className)}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium text-foreground">{title}</h2>
        {actions}
      </div>
      <div className={cn("flex flex-col", bodyClassName)}>{children}</div>
    </section>
  );
}

/** One row: title and detail, a status on the right, actions below or beside. */
export function ListRow({
  title,
  detail,
  status,
  actions,
  className,
}: {
  title: ReactNode;
  detail?: ReactNode;
  status?: ReactNode;
  actions?: ReactNode;
  className?: string;
}): ReactNode {
  return (
    <div className={cn("flex min-h-(--row-h) items-center gap-3 border-b border-border py-2 text-sm", className)}>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-foreground">{title}</span>
        {detail ? <span className="truncate text-xs text-muted-foreground">{detail}</span> : null}
      </div>
      {status}
      {actions}
    </div>
  );
}

/** A header row that indents by `level` and, when `expanded` is given, folds its children. Children show names, never the parent's identity again. */
export function TreeRow({
  level,
  header,
  expanded,
  onToggle,
  children,
}: {
  level: number;
  header: ReactNode;
  expanded?: boolean;
  onToggle?: () => void;
  children?: ReactNode;
}): ReactNode {
  const foldable = expanded !== undefined;
  return (
    <div role="treeitem" aria-level={level} aria-expanded={foldable ? expanded : undefined} aria-selected={false} tabIndex={-1} className="flex flex-col">
      <div style={{ paddingLeft: `calc(${level} * var(--space-4))` }} className="flex min-h-(--row-h) items-center gap-2 text-sm">
        {foldable ? (
          <button
            type="button"
            aria-label={expanded ? "Collapse" : "Expand"}
            onClick={onToggle}
            className="inline-flex size-(--hit) items-center justify-center md:size-6"
          >
            <ChevronRight className={cn("size-4 transition-transform duration-(--motion-base)", expanded && "rotate-90")} />
          </button>
        ) : null}
        <div className="min-w-0 flex-1 truncate">{header}</div>
      </div>
      {children && (!foldable || expanded) ? <div role="group">{children}</div> : null}
    </div>
  );
}

/** The flat navigation tree (sidebar): rows are siblings, indented by a guide line. Level 1 is a thread under its wolf, level 2 a subagent under its thread. */
export function treeIndentClass(level: 1 | 2): string {
  return level === 1 ? "ml-4 w-[calc(100%-1rem)] rounded-l-none border-l border-border" : "ml-10 w-[calc(100%-2.5rem)] border-l border-border";
}

/** The foldable header of a flat tree group: chevron, then the header content. Extra props (data-testid, data-wolf) go to the button. */
export function TreeHeader({
  expanded,
  onToggle,
  className,
  children,
  ...rest
}: {
  expanded: boolean;
  onToggle: () => void;
  className?: string;
  children: ReactNode;
  "data-testid"?: string;
  "data-wolf"?: string;
}): ReactNode {
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <button
      type="button"
      {...rest}
      aria-expanded={expanded}
      onClick={onToggle}
      className={cn("mb-0.5 mt-1 flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left hover:bg-accent", className)}
    >
      <Chevron className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
      {children}
    </button>
  );
}
