"use client";
// SidePanel: a docked right-hand panel from md up, the bottom Sheet (sheet.tsx) on a phone. Sheet is the modal form and stays the one overlay implementation.
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { IconButton } from "./button";
import { Sheet } from "./sheet";
import { useIsWide } from "./use-media";

export { Sheet } from "./sheet";

export function SidePanel({ open, onClose, title, children, footer }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode }): ReactNode {
	const wide = useIsWide();
	if (!open) return null;
	if (!wide) return <Sheet open onClose={onClose} title={title} footer={footer}>{children}</Sheet>;
	return (
		<aside aria-label={title} className="flex h-full w-96 max-w-full shrink-0 flex-col border-l border-border bg-popover">
			<div className="flex shrink-0 items-center justify-between gap-2 p-4 pb-3">
				<h2 className="text-base font-medium">{title}</h2>
				<IconButton label="Close" title="Close" onClick={onClose}><X /></IconButton>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto px-4 pb-3">{children}</div>
			{footer ? <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border px-4 py-3">{footer}</div> : null}
		</aside>
	);
}
