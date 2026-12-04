"use client";
import type { ThreadColor } from "@wolfpack/protocol";
import { MoreVertical } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";
import { cn } from "../../../shared/ui/cn";
import { zClass } from "../../../shared/ui/z-layers";
import { ColorPicker } from "./ColorPicker";

const item = "flex min-h-11 w-full items-center px-3 text-left text-sm hover:bg-muted disabled:opacity-50";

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
 * Colour opens the palette in the menu; Remove asks first. It closes when an item is chosen or the button is pressed
 * again, not on an outside press: a press elsewhere while a write is running must not hide the control that is waiting.
 */
export function ThreadActionsMenu({ closed, canReopen, disabled, onClose, onReopen, onRemove, onColor, color }: ThreadActionsProps): ReactNode {
	const [open, setOpen] = useState(false);
	const [picking, setPicking] = useState(false);
	const choose = (act: () => void) => () => { setOpen(false); act(); };
	const toggle = () => { setOpen(!open); setPicking(false); };
	return (
		<div className="relative shrink-0">
			<button type="button" aria-label="Thread actions" aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={toggle} className="flex size-11 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50">
				<MoreVertical className="size-5" aria-hidden="true" />
			</button>
			{open && (
				<div role="menu" data-testid="thread-actions-menu" className={cn("absolute right-0 top-full mt-1 min-w-36 overflow-hidden rounded-md border border-border bg-popover text-popover-foreground shadow-md", zClass.dropdown)}>
					{!closed && <button type="button" role="menuitem" className={item} onClick={choose(onClose)}>Close thread</button>}
					{closed && canReopen && <button type="button" role="menuitem" className={item} onClick={choose(onReopen)}>Reopen</button>}
					{onColor && <button type="button" role="menuitem" aria-expanded={picking} className={item} onClick={() => setPicking(!picking)}>Colour</button>}
					{onColor && picking && <ColorPicker current={color} disabled={disabled} onPick={(c) => { setOpen(false); setPicking(false); onColor(c); }} />}
					{onRemove && <button type="button" role="menuitem" className={cn(item, "text-destructive")} onClick={choose(onRemove)}>Remove…</button>}
				</div>
			)}
		</div>
	);
}
