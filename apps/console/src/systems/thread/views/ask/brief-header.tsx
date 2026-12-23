// The brief at the top of a thread: a headline, a few context bullets, and a way into the thread for the longer version.
// Self-contained so the floating bar can draw the same header.
import { useState, type ReactNode } from "react";
import { cn } from "../../../../shared/ui/cn";
import { InlineMarkdown } from "../../../../shared/ui/message";

export interface Brief {
  headline: string;
  context?: string[];
  /** Present (even as "") when a longer version exists; its text is the button's tooltip. */
  more?: string;
}

/** A bullet longer than this many characters is clamped until expanded. */
const LONG_BULLET = 160;

function Bullet({ text, compact }: { text: string; compact: boolean }): ReactNode {
  const [open, setOpen] = useState(false);
  const long = text.length > LONG_BULLET;
  return (
    <li className="flex gap-1.5">
      <span aria-hidden="true">•</span>
      <span className="min-w-0 flex-1">
        <span className={cn(long && !open && "line-clamp-2")} data-clamped={long && !open}>
          <InlineMarkdown>{text}</InlineMarkdown>
        </span>
        {long && (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className={cn("ml-1 min-h-11 text-xs underline md:min-h-0", compact && "text-[11px]")}
          >
            {open ? "less" : "more"}
          </button>
        )}
      </span>
    </li>
  );
}

export function BriefHeader({
  brief,
  onOpenThread,
  compact = false,
  className,
}: {
  brief: Brief;
  onOpenThread?: () => void;
  compact?: boolean;
  className?: string;
}): ReactNode {
  const bullets = brief.context ?? [];
  return (
    <div data-testid="brief-header" data-compact={compact} className={cn("flex flex-col gap-1", className)}>
      <div className={cn("font-semibold", compact ? "text-sm" : "text-base")}>
        <InlineMarkdown>{brief.headline}</InlineMarkdown>
      </div>
      {bullets.length > 0 && (
        <ul className={cn("flex list-none flex-col gap-0.5 p-0 text-muted-foreground", compact ? "text-[11px]" : "text-xs")}>
          {bullets.map((b, i) => (
            <Bullet key={i} text={b} compact={compact} />
          ))}
        </ul>
      )}
      {brief.more !== undefined && (
        <button
          type="button"
          title={brief.more}
          onClick={() => onOpenThread?.()}
          className="min-h-11 self-start text-left text-xs text-primary underline md:min-h-0"
        >
          Open thread for more
        </button>
      )}
    </div>
  );
}
