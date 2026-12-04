// Loading, empty and error blocks for panes and lists. EmptyPage (empty-page.tsx) stays the whole-page version.
import type { ReactNode } from "react";
import { BrailleSpinner } from "./braille-spinner";
import { cn } from "./cn";

const BOX = "flex flex-col items-start gap-2 p-4 text-sm";

export function LoadingState({ label = "Loading", className }: { label?: string; className?: string }): ReactNode {
	return (
		<div className={cn(BOX, "flex-row items-center text-muted-foreground", className)}>
			<BrailleSpinner label={label} />
			<span>{label}</span>
		</div>
	);
}

export function EmptyState({ title, hint, className }: { title: string; hint?: string; className?: string }): ReactNode {
	return (
		<div className={cn(BOX, className)}>
			<p className="font-medium text-foreground">{title}</p>
			{hint ? <p className="text-muted-foreground">{hint}</p> : null}
		</div>
	);
}

export function ErrorState({ message, onRetry, className }: { message: string; onRetry?: () => void; className?: string }): ReactNode {
	return (
		<div role="alert" className={cn(BOX, className)}>
			<p className="text-destructive">{message}</p>
			{onRetry ? (
				<button type="button" onClick={onRetry} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-border px-3 hover:bg-accent">
					Retry
				</button>
			) : null}
		</div>
	);
}
