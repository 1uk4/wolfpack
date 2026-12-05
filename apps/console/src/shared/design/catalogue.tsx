"use client";
// The design catalogue: every shared/ui part with its variants and states, on one full-width page (#/design). Dev and preview only (enabled.ts).
// Add a section here in the same commit as each new primitive.
import type { ReactNode } from "react";
import { EmptyState, ErrorState, LoadingState } from "../ui/states";

/** One catalogue section: the part's name, a line on when to use it, and its variants/states laid out. */
export function Spec({ name, note, children }: { name: string; note?: string; children: ReactNode }): ReactNode {
	return (
		<section aria-label={name} data-spec={name} className="flex flex-col gap-3 border-b border-border pb-6">
			<header>
				<h2 className="text-lg font-medium">{name}</h2>
				{note ? <p className="text-sm text-muted-foreground">{note}</p> : null}
			</header>
			<div className="flex flex-wrap items-start gap-4">{children}</div>
		</section>
	);
}

/** A labelled cell for one variant or state. */
export function Variant({ label, children }: { label: string; children: ReactNode }): ReactNode {
	return (
		<div className="flex min-w-40 flex-col gap-2" data-variant={label}>
			<span className="text-xs text-muted-foreground">{label}</span>
			{children}
		</div>
	);
}

export function DesignCatalogue(): ReactNode {
	return (
		<div className="flex w-full flex-col gap-6 p-4 md:p-6" data-testid="design-catalogue">
			<h1 className="text-xl font-medium">Design catalogue</h1>
			<Spec name="States" note="Loading, empty and error: one set for every list and pane.">
				<Variant label="loading"><LoadingState /></Variant>
				<Variant label="empty"><EmptyState title="Nothing here" hint="Items you add show up here." /></Variant>
				<Variant label="error"><ErrorState message="Could not load." onRetry={() => {}} /></Variant>
			</Spec>
		</div>
	);
}
