// Two panes from md up (a 20rem list and the detail); one pane below md: the list, or the detail with a Back button once selected.
// Each pane is its own scroller, so the document never scrolls.
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "./cn";

export interface ListDetailProps {
	list: ReactNode;
	detail: ReactNode;
	/** True when an item is open. On a phone this swaps the list for the detail. */
	selected: boolean;
	onBack: () => void;
	listLabel: string;
	detailLabel: string;
	className?: string;
}

export function ListDetail({ list, detail, selected, onBack, listLabel, detailLabel, className }: ListDetailProps): ReactNode {
	return (
		<div className={cn("flex h-full min-h-0 w-full", className)}>
			<section aria-label={listLabel} className={cn("overflow-y-auto min-h-0 w-full md:w-80 md:shrink-0 md:border-r md:border-border", selected ? "hidden md:block" : "block")}>
				{list}
			</section>
			<section aria-label={detailLabel} className={cn("overflow-y-auto min-h-0 min-w-0 flex-1 flex-col", selected ? "flex" : "hidden md:flex")}>
				{selected ? (
					<div className="sticky top-0 z-10 flex shrink-0 items-center border-b border-border bg-background md:hidden">
						<button type="button" aria-label="Back" onClick={onBack} className="inline-flex min-h-11 min-w-11 items-center justify-center md:hidden">
							<ArrowLeft aria-hidden="true" className="size-5" />
						</button>
					</div>
				) : null}
				{detail}
			</section>
		</div>
	);
}
