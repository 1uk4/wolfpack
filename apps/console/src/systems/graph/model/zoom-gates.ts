/** How far past its gate a label fades out, as a fraction of the gate. */
export const LABELS_FADE_RATIO = 0.5;

export function clamp01(v: number): number {
	return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Zoom ratio: fit scale over the current scale. Below 1 the camera is zoomed in past the fit. */
export function zoomRatioOf(kFit: number, k: number): number {
	return kFit / k;
}

/** Label opacity at a zoom ratio: 1 up to the gate, then a linear fade to 0 over `span` of the gate. */
export function labelAlpha(ratio: number, gate: number, span: number = LABELS_FADE_RATIO): number {
	return clamp01(1 - (ratio - gate) / (gate * span));
}

/**
 * Section (cluster region tint + cluster label) opacity at a camera ratio.
 * Sections fade IN as you zoom into them: 1 at/below labelZoom (zoomed in),
 * 0 at labelZoom + span and beyond (zoomed out). Same threshold and smooth
 * span as labelAlpha; before, sections used 1 - labelAlpha (the reverse).
 */
export function sectionAlpha(
	ratio: number,
	labelZoom: number,
	span: number = LABELS_FADE_RATIO,
): number {
	return labelAlpha(ratio, labelZoom, span);
}
