// Appearance value rules (pure). A parse returns the value to store (null = unset) or an error to show; an error writes nothing.
export type Parsed<T> = { ok: true; value: T | null } | { ok: false; error: string };

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/;

/** `#rgb` or `#rrggbb`; the short form is expanded and the result lower-cased. Empty means unset. */
export function parseHex(input: string): Parsed<string> {
	const s = input.trim().toLowerCase();
	if (s === "") return { ok: true, value: null };
	const m = HEX.exec(s);
	if (!m) return { ok: false, error: "must be a #hex colour" };
	const h = m[1]!;
	return { ok: true, value: h.length === 3 ? `#${[...h].map((c) => c + c).join("")}` : s };
}

function parseClamped(input: string, min: number, max: number): Parsed<number> {
	const s = input.trim();
	if (s === "") return { ok: true, value: null };
	const n = Number(s);
	if (!Number.isFinite(n)) return { ok: false, error: "must be a number" };
	return { ok: true, value: Math.min(max, Math.max(min, Math.round(n))) };
}

export const DEFAULT_SIZE = 16;
export const DEFAULT_WEIGHT = 600;
/** Reading font size: an integer 12-24. */
export const parseSize = (input: string): Parsed<number> => parseClamped(input, 12, 24);
/** Heading weight: an integer 100-900. */
export const parseWeight = (input: string): Parsed<number> => parseClamped(input, 100, 900);

const channels = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (c: number[], add: number): string => `#${c.map((v) => Math.min(255, v + add).toString(16).padStart(2, "0")).join("")}`;

/** The dark palette derived from a background (`#rrggbb`): each channel plus a fixed step, capped at 255. */
export function darkPalette(bg: string): Record<string, string> {
	const c = channels(bg);
	return {
		"--background": bg,
		"--primary-foreground": bg,
		"--card": toHex(c, 8),
		"--popover": toHex(c, 8),
		"--secondary": toHex(c, 8),
		"--muted": toHex(c, 8),
		"--accent": toHex(c, 22),
		"--border": toHex(c, 47),
		"--input": toHex(c, 47),
	};
}
