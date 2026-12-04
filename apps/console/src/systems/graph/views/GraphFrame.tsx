"use client";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

/**
 * The graph page's box. The shell gives a page no definite height (main scrolls), so the page is sized to the viewport minus the phone tab bar
 * (main pads 4rem + safe-bottom); the desktop sidebar sits beside main, so there it is a full viewport minus the banner.
 * The connection banner sits in the flow above the page inside main: its height is read from the section's offset and handed back through --banner-h.
 */
// TODO(F17a css rename: h-viewport/--viewport-h): h-app and --dvh below take the new names when F17a lands.
export function GraphFrame({ children }: { children: ReactNode }) {
	const ref = useRef<HTMLElement>(null);
	const [banner, setBanner] = useState(0);
	useEffect(() => {
		const el = ref.current;
		const host = el?.offsetParent;
		if (!el || !host) return;
		const measure = () => setBanner(el.offsetTop);
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(host);
		return () => ro.disconnect();
	}, []);
	return (
		<section
			ref={ref}
			style={{ "--banner-h": `${banner}px` } as CSSProperties}
			className="flex h-[calc(var(--dvh)-4rem-var(--safe-bottom)-var(--banner-h))] min-h-0 w-full flex-col overflow-hidden md:h-[calc(var(--dvh)-var(--banner-h))]"
			aria-label="Graph"
		>
			{children}
		</section>
	);
}
