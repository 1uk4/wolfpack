import { useEffect, useState } from "react";
import { cn } from "./cn";

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const FRAME_MS = 80;

function prefersReducedMotion(): boolean {
	return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Ten braille frames at about 80 ms; one still frame under reduced motion. */
export function BrailleSpinner({ label = "Working", className }: { label?: string; className?: string }) {
	const [frame, setFrame] = useState(0);
	useEffect(() => {
		if (prefersReducedMotion()) return;
		const timer = setInterval(() => setFrame((f) => (f + 1) % FRAMES.length), FRAME_MS);
		return () => clearInterval(timer);
	}, []);
	return (
		<span role="status" data-testid="braille-spinner" aria-label={label} className={cn("inline-block w-[1ch] shrink-0 font-mono leading-none", className)}>
			<span aria-hidden="true">{FRAMES[frame]}</span>
		</span>
	);
}
