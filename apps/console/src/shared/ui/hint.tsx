"use client";
// A small tooltip for icon-only controls: on hover and keyboard focus for a mouse, on a long press for a finger (which has no hover).
// The tip sits beside the control it labels.
import { useEffect, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { cn } from "./cn";
import { createLongPress } from "./long-press";

type Side = "top" | "bottom" | "left" | "right";
const SIDE: Record<Side, string> = {
	top: "bottom-full left-1/2 mb-1.5 -translate-x-1/2",
	bottom: "top-full left-1/2 mt-1.5 -translate-x-1/2",
	left: "right-full top-1/2 mr-1.5 -translate-y-1/2",
	right: "left-full top-1/2 ml-1.5 -translate-y-1/2",
};

export function Hint({ label, side = "top", block = false, children }: { label: string; side?: Side; /** Fill the width of the parent (a full-width row). */ block?: boolean; children: ReactElement }): ReactNode {
	const [hover, setHover] = useState(false);
	const [pressed, setPressed] = useState(false);
	const press = useMemo(() => createLongPress(() => setPressed(true), () => setPressed(false)), []);
	useEffect(() => press.dispose, [press]);
	const show = hover || pressed;
	return (
		<span
			className={cn("relative", block ? "flex w-full" : "inline-flex")}
			onPointerEnter={(e) => e.pointerType !== "touch" && setHover(true)}
			onPointerLeave={() => setHover(false)}
			onFocus={() => setHover(true)}
			onBlur={() => setHover(false)}
			onPointerDown={(e) => press.down(e)}
			onPointerMove={(e) => press.move(e)}
			onPointerUp={press.end}
			onPointerCancel={press.end}
			onClickCapture={(e) => {
				if (press.swallowClick()) {
					e.preventDefault();
					e.stopPropagation();
				}
			}}
		>
			{children}
			{show ? (
				<span role="tooltip" className={cn("pointer-events-none absolute z-50 whitespace-nowrap rounded-md border border-border bg-card px-2 py-1 text-xs text-foreground shadow-md", SIDE[side])}>
					{label}
				</span>
			) : null}
		</span>
	);
}
