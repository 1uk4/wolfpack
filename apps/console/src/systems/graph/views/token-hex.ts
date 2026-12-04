const GREY = "#888888";

/** An RGBA pixel as "#rrggbb"; grey when nothing was painted (no pixel, or fully transparent). */
export function toHex(pixel: ArrayLike<number> | undefined): string {
	if (!pixel || pixel.length < 4 || pixel[3] === 0) return GREY;
	return `#${[0, 1, 2].map((i) => Math.round(pixel[i]!).toString(16).padStart(2, "0")).join("")}`;
}

/** A theme CSS variable (e.g. "--primary") as "#rrggbb": the browser paints it onto a 1x1 canvas, so any colour syntax resolves. */
export function tokenHex(name: string): string {
	try {
		const css = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
		const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true } as CanvasRenderingContext2DSettings);
		if (!css || !ctx) return GREY;
		ctx.canvas.width = ctx.canvas.height = 1;
		ctx.fillStyle = css;
		ctx.fillRect(0, 0, 1, 1);
		return toHex(ctx.getImageData(0, 0, 1, 1).data);
	} catch {
		return GREY;
	}
}

/** Re-runs `onChange` when the light/dark theme flips: the html class or data-theme attribute, or the device preference. Returns the stop function. */
export function watchTheme(onChange: () => void): () => void {
	const mo = typeof MutationObserver === "undefined" ? null : new MutationObserver(onChange);
	mo?.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
	const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
	mq?.addEventListener?.("change", onChange);
	return () => {
		mo?.disconnect();
		mq?.removeEventListener?.("change", onChange);
	};
}
