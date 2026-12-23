import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

/** The Settings look: an inset card (rounded border, hairline-divided rows about 42px) with an optional small title above it. */
export function SettingsGroup({ title, children }: { title?: string; children: ReactNode }): ReactNode {
  return (
    <div className="mb-6">
      {title ? <h2 className="mx-1 mb-1.5 text-xs text-muted-foreground">{title}</h2> : null}
      <div className="overflow-hidden rounded-xl border border-border bg-card">{children}</div>
    </div>
  );
}

/** One row of a SettingsGroup that opens a deeper page: label, optional value, chevron at the right. */
export function SettingsGoRow({ href, children, detail }: { href: string; children: ReactNode; detail?: ReactNode }): ReactNode {
  return (
    <a href={href} className="flex min-h-[42px] items-center gap-3 border-t border-border px-3.5 py-2 text-sm first:border-t-0 hover:bg-neutral-500/10">
      <span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
      {detail ? <span className="flex items-center gap-2 text-muted-foreground">{detail}</span> : null}
      <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
    </a>
  );
}
