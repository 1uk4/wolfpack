"use client";
/**
 * "Focus thread": a target button in the chat bar header. On the graph it eases the camera to this chat's thread node (the live layer answers the
 * event); anywhere else it opens /graph with the same request in the URL. Icon-only: a tooltip and aria-label carry the name.
 */
import { LocateFixedIcon } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { Hint } from "@/components/ui/hint";
import { FOCUS_THREAD_EVENT, focusThreadHref, type FocusThreadRef } from "@/src/core";
import { cn } from "@/lib/utils";

export function FocusThreadButton({ target, className }: { target: FocusThreadRef | null; className?: string }) {
	const router = useRouter();
	const onGraph = usePathname() === "/graph";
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
					if (!target) return;
					if (onGraph) window.dispatchEvent(new CustomEvent(FOCUS_THREAD_EVENT, { detail: target }));
					else router.push(focusThreadHref(target));
				}}
				className={cn("hit-area flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40", className)}
			>
				<LocateFixedIcon className="size-4" />
			</button>
		</Hint>
	);
}
