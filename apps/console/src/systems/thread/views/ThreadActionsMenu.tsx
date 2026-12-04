"use client";
import { MoreVertical } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";
import { cn } from "../../../shared/ui/cn";
import { zClass } from "../../../shared/ui/z-layers";

const item = "flex min-h-11 w-full items-center px-3 text-left text-sm hover:bg-muted disabled:opacity-50";

/**
 * The header menu of one thread. Open thread: Close. Closed thread: Reopen (only when the owner closed it).
 * It closes when an item is chosen or the button is pressed again, not on an outside press: a press elsewhere
 * while a write is running must not hide the control that is waiting.
 */
export function ThreadActionsMenu({ closed, canReopen, disabled, onClose, onReopen, onRemove }: { closed: boolean; canReopen: boolean; disabled: boolean; onClose(): void; onReopen(): void; onRemove?: (() => void) | undefined }): ReactNode {
	const [open, setOpen] = useState(false);
	const choose = (act: () => void) => () => { setOpen(false); act(); };
	return (
		<div className="relative shrink-0">
			<button type="button" aria-label="Thread actions" aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)} className="flex size-11 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50">
				<MoreVertical className="size-5" aria-hidden="true" />
			</button>
			{open && (
				<div role="menu" data-testid="thread-actions-menu" className={cn("absolute right-0 top-full mt-1 min-w-36 overflow-hidden rounded-md border border-border bg-popover text-popover-foreground shadow-md", zClass.dropdown)}>
					{!closed && <button type="button" role="menuitem" className={item} onClick={choose(onClose)}>Close thread</button>}
					{closed && canReopen && <button type="button" role="menuitem" className={item} onClick={choose(onReopen)}>Reopen</button>}
					{onRemove && <button type="button" role="menuitem" className={cn(item, "text-destructive")} onClick={choose(onRemove)}>Remove…</button>}
				</div>
			)}
		</div>
	);
}
