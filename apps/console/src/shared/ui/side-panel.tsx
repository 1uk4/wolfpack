"use client";
// SidePanel: a docked right-hand panel from md up, the bottom Sheet (sheet.tsx) on a phone. Both attach to the edge they open from and never float:
// the desktop panel is full height, flush right, on the page surface with one left border, and its header row is the page header's height so the divider line runs on unbroken.
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { IconButton } from "./button";
import { Sheet } from "./sheet";
import { useIsWide } from "./use-media";

export { Sheet } from "./sheet";

export function SidePanel({
  open,
  onClose,
  title,
  header,
  children,
  footer,
  layout,
  contained,
  overlay,
  peek,
  onPeekToggle,
}: {
  peek?: boolean;
  onPeekToggle?: () => void;
  open: boolean;
  onClose: () => void;
  title: string;
  /** Replaces the title text in the header row (a tab row, say); the title still names the panel for assistive tech. */ header?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** Force the layout (the catalogue shows both); default follows the viewport. */ layout?: "side" | "bottom";
  /** Phone sheet only: fill the nearest positioned ancestor instead of the viewport. */ contained?: boolean;
  /** A narrow host (a pane): a right-edge sheet over the host's content instead of a docked column. */ overlay?: boolean;
}): ReactNode {
  const wide = useIsWide();
  if (!open) return null;
  if (overlay)
    return (
      <Sheet open onClose={onClose} title={title} header={header} footer={footer} layout="side" contained>
        {children}
      </Sheet>
    );
  if ((layout ?? (wide ? "side" : "bottom")) === "bottom")
    return (
      <Sheet
        open
        onClose={onClose}
        title={title}
        header={header}
        footer={footer}
        layout="bottom"
        contained={contained ?? false}
        peek={peek}
        onPeekToggle={onPeekToggle}
      >
        {children}
      </Sheet>
    );
  return (
    <aside aria-label={title} data-layout="side" className="flex h-full w-96 max-w-full shrink-0 flex-col border-l border-border bg-background">
      <div className="flex h-(--header-h) shrink-0 items-center justify-between gap-2 border-b border-border px-4">
        {header ? <div className="min-w-0 flex-1">{header}</div> : <h2 className="text-base font-medium">{title}</h2>}
        <IconButton label="Close" title="Close" onClick={onClose}>
          <X />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
      {footer ? <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border px-4 py-3">{footer}</div> : null}
    </aside>
  );
}
