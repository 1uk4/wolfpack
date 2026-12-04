// TODO(F17b shared states): a local stand-in for F17b's shared/ui/states.tsx, with the same export names and props. When F17b lands, delete this
// file and change the import in ActivityPage.tsx / ActivityHistoryView.tsx to "../../../shared/ui/states".
import type { ReactNode } from "react";

const BOX = "flex flex-col items-start gap-2 p-4 text-sm";

export function LoadingState({ label = "Loading", className }: { label?: string; className?: string }): ReactNode {
	return (
		<div role="status" className={`${BOX} text-muted-foreground ${className ?? ""}`}>
			{label}
		</div>
	);
}

export function EmptyState({ title, hint, className }: { title: string; hint?: string; className?: string }): ReactNode {
	return (
		<div className={`${BOX} ${className ?? ""}`}>
			<p className="font-medium text-foreground">{title}</p>
			{hint ? <p className="text-muted-foreground">{hint}</p> : null}
		</div>
	);
}

export function ErrorState({ message, onRetry, className }: { message: string; onRetry?: () => void; className?: string }): ReactNode {
	return (
		<div role="alert" className={`${BOX} ${className ?? ""}`}>
			<p className="text-destructive">{message}</p>
			{onRetry ? (
				<button type="button" onClick={onRetry} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-border px-3 hover:bg-accent">
					Retry
				</button>
			) : null}
		</div>
	);
}
