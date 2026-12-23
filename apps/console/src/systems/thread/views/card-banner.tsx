import { ChevronDown, ChevronUp } from "lucide-react";
import type { ReactNode } from "react";

/** "N cards waiting": the collapsed stack (and the phone's whole stack). Tapping it opens or closes the cards. */
export function CardBanner({ count, open, onToggle }: { count: number; open: boolean; onToggle(): void }): ReactNode {
  if (count === 0) return null;
  const Icon = open ? ChevronDown : ChevronUp;
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="flex min-h-11 w-full items-center justify-between rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 text-sm font-medium"
    >
      {count === 1 ? "1 card waiting" : `${count} cards waiting`}
      <Icon className="size-4" aria-hidden="true" />
    </button>
  );
}
