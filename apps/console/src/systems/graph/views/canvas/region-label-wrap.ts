export const REGION_LABEL_MAX_WIDTH = 220;
export const REGION_LABEL_MAX_LINES = 3;
export const REGION_LABEL_LINE_HEIGHT = 1.3;

const ELLIPSIS = "…";

/** Longest prefix of `text` that fits `width` (at least one character). */
function fitPrefix(text: string, measure: (s: string) => number, width: number): number {
	let n = 1;
	while (n < text.length && measure(text.slice(0, n + 1)) <= width) n++;
	return n;
}

/** `text` cut and closed with an ellipsis so the result fits `width`; unchanged when it already fits without one being needed. */
function ellipsise(text: string, measure: (s: string) => number, width: number): string {
	let cut = text;
	while (cut.length > 0 && measure(cut + ELLIPSIS) > width) cut = cut.slice(0, -1);
	return cut.trimEnd() + ELLIPSIS;
}

/**
 * Wraps a cluster label: breaks between words, splits a word wider than the line by characters, and folds
 * whatever is past `maxLines` into the last line, ellipsised to fit. `measure` gives the text's width in px.
 */
export function wrapRegionLabel(
	text: string,
	measure: (s: string) => number,
	maxWidth: number = REGION_LABEL_MAX_WIDTH,
	maxLines: number = REGION_LABEL_MAX_LINES,
): string[] {
	const pieces: string[] = [];
	for (const word of text.split(/\s+/).filter(Boolean)) {
		let rest = word;
		while (measure(rest) > maxWidth && rest.length > 1) {
			const n = fitPrefix(rest, measure, maxWidth);
			pieces.push(rest.slice(0, n));
			rest = rest.slice(n);
			if (rest.length === 0) break;
			if (measure(rest) <= maxWidth) break;
		}
		pieces.push(rest);
	}
	const lines: string[] = [];
	for (const piece of pieces) {
		const last = lines[lines.length - 1];
		if (last !== undefined && measure(`${last} ${piece}`) <= maxWidth) lines[lines.length - 1] = `${last} ${piece}`;
		else lines.push(piece);
	}
	if (lines.length <= maxLines) return lines;
	const kept = lines.slice(0, maxLines - 1);
	kept.push(ellipsise(lines.slice(maxLines - 1).join(" "), measure, maxWidth));
	return kept;
}
