"use client";
/**
 * "Focus thread": a target button in the chat bar header. When the focused pane is the graph it eases the camera to this chat's thread node
 * (the live layer answers the event); anywhere else it opens the graph beside the focused pane, with the same request in the URL (the pane
 * controller's openInOther). Icon-only: a tooltip and aria-label carry the name.
 */
import { LocateFixedIcon } from "lucide-react";
import { FOCUS_THREAD_EVENT, focusThreadHref, type FocusThreadRef } from "../../systems/graph/model/live/focus-thread";
import { useLayoutOptional } from "../panes/pane-context";
import { cn } from "../ui/cn";
import { Hint } from "../ui/hint";

/** The graph system's single route. */
const GRAPH_PATH = "/graph";

/** Is this pane route the graph page? */
export const isGraphRoute = (route: string | undefined): boolean => (route ?? "").split("?")[0] === GRAPH_PATH;

export function FocusThreadButton({ target, className }: { target: FocusThreadRef | null; className?: string }) {
	const value = useLayoutOptional();
	const onGraph = isGraphRoute(value?.layout.panes[value.layout.focus]?.route);
	const disabled = target === null;
	const label = disabled ? "No thread" : "Focus thread";
	return (
		<Hint label={label}>
			<button
				type="button"
				aria-label="Focus thread"
				disabled={disabled}
				data-testid="focus-thread"
				onClick={(e) => {
					e.stopPropagation();
					if (!target || !value) return;
					if (onGraph) window.dispatchEvent(new CustomEvent(FOCUS_THREAD_EVENT, { detail: target }));
					else value.ctl.openInOther(value.layout.focus, focusThreadHref(target));
				}}
				className={cn("hit-area flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40", className)}
			>
				<LocateFixedIcon className="size-4" />
			</button>
		</Hint>
	);
}
