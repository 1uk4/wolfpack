import { cn } from "./cn";
import { shortWorkId } from "./markdown/work-id-link";

/**
 * A full work item id in a message as a compact chip showing the short id.
 * The hover card (item facts, open thread) is added by the work system; this shared chip carries the id for it
 * (`data-work-id`) and stays plain text-sized so it sits inside a sentence. `inert` is for markdown inside buttons.
 */
export function WorkIdChip({ id, inert, className }: { id: string; inert?: boolean; className?: string }) {
	return (
		<span
			data-work-id={id}
			data-inert={inert ? "" : undefined}
			title={id}
			className={cn("mx-0.5 inline-flex items-center rounded-md border bg-muted px-1.5 py-0.5 align-baseline font-mono text-[0.85em] leading-none text-foreground", className)}
		>
			{shortWorkId(id)}
		</span>
	);
}
