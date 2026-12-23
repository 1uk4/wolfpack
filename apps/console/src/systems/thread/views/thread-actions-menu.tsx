"use client";
import type { ThreadColor } from "@wolfpack/protocol";
import { MoreVertical } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../../shared/ui/dropdown-menu";
import { ColorPicker } from "./color-picker";

export interface ThreadActionsProps {
  closed: boolean;
  canReopen: boolean;
  disabled: boolean;
  onClose(): void;
  onReopen(): void;
  onRemove?: (() => void) | undefined;
  /** Present when the thread's colour can be written. `color` is the one set on the thread. */
  onColor?: ((color: ThreadColor | null) => void) | undefined;
  color?: ThreadColor | undefined;
}

/**
 * The header menu of one thread. Open thread: Close. Closed thread: Reopen (only when the owner closed it).
 * Colour opens the palette in the menu; Remove asks first. The menu is portalled above the panes and closes on a choice, an outside press or Esc.
 */
export function ThreadActionsMenu({ closed, canReopen, disabled, onClose, onReopen, onRemove, onColor, color }: ThreadActionsProps): ReactNode {
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setPicking(false);
      }}
    >
      <DropdownMenuTrigger
        aria-label="Thread actions"
        disabled={disabled}
        className="flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
      >
        <MoreVertical className="size-5" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent data-testid="thread-actions-menu" className="min-w-36">
        {!closed && <DropdownMenuItem onSelect={onClose}>Close thread</DropdownMenuItem>}
        {closed && canReopen && <DropdownMenuItem onSelect={onReopen}>Reopen</DropdownMenuItem>}
        {onColor && (
          <DropdownMenuItem
            aria-expanded={picking}
            onSelect={(e) => {
              e.preventDefault();
              setPicking(!picking);
            }}
          >
            Colour
          </DropdownMenuItem>
        )}
        {onColor && picking && (
          <ColorPicker
            current={color}
            disabled={disabled}
            onPick={(c) => {
              setOpen(false);
              setPicking(false);
              onColor(c);
            }}
          />
        )}
        {onRemove && (
          <DropdownMenuItem className="text-destructive" onSelect={onRemove}>
            Remove…
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
