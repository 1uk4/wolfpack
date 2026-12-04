// The hub pref `console.settings`: one object shared by the sections of this page. A write reads the stored object, changes one key and
// writes it back, so a key this page does not know (or another section owns) is never dropped.
import { darkPalette, parseHex, parseSize, parseWeight } from "./appearance";
import type { ThemePreference } from "./theme-seam";

export interface Appearance {
	mode?: ThemePreference;
	background?: string | null;
	fontFamily?: string | null;
	proseFontSize?: number | null;
	sessionNameSerif?: boolean;
	headingWeight?: number | null;
	boldColor?: string | null;
	italicColor?: string | null;
}
export type ConsoleSettings = Record<string, unknown> & { appearance?: Appearance };

export const MODES: readonly ThemePreference[] = ["system", "light", "dark"];

/** The stored value as an object; anything else counts as nothing stored. */
export function asSettings(v: unknown): ConsoleSettings {
	return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as ConsoleSettings) : {};
}

/** The stored appearance, with a wrong type per field dropped to its default. */
export function readAppearance(s: ConsoleSettings): Appearance {
	const a = s.appearance !== null && typeof s.appearance === "object" ? (s.appearance as Record<string, unknown>) : {};
	const str = (k: string) => (typeof a[k] === "string" && (a[k] as string).trim() !== "" ? (a[k] as string) : null);
	const num = (k: string) => (typeof a[k] === "number" && Number.isFinite(a[k]) ? (a[k] as number) : null);
	// A stored colour must be #rgb or #rrggbb (else null); numbers clamp into their range.
	const hex = (k: string) => { const t = str(k); if (t === null) return null; const p = parseHex(t); return p.ok ? p.value : null; };
	const clamp = (k: string, f: (s: string) => ReturnType<typeof parseSize>) => { const n = num(k); if (n === null) return null; const p = f(String(n)); return p.ok ? p.value : null; };
	return {
		mode: MODES.includes(a.mode as ThemePreference) ? (a.mode as ThemePreference) : "system",
		background: hex("background"),
		fontFamily: str("fontFamily"),
		proseFontSize: clamp("proseFontSize", parseSize),
		sessionNameSerif: a.sessionNameSerif === false ? false : true,
		headingWeight: clamp("headingWeight", parseWeight),
		boldColor: hex("boldColor"),
		italicColor: hex("italicColor"),
	};
}

/** The CSS variables an appearance sets. A custom background applies in dark mode only (`dark`). Variables not returned are cleared. */
export function appearanceVars(a: Appearance, dark: boolean): Record<string, string> {
	const v: Record<string, string> = {};
	if (dark && a.background) Object.assign(v, darkPalette(a.background));
	// The family goes into a quoted CSS font-family value: strip quotes and backslashes so a stored name cannot close the string and inject other declarations.
	if (a.fontFamily) v["--font-prose"] = `"${a.fontFamily.replace(/["\\]/g, "")}", var(--font-inter), ui-sans-serif, system-ui, sans-serif`;
	if (a.proseFontSize) v["--wp-prose-size"] = `${a.proseFontSize}px`;
	if (a.sessionNameSerif === false) v["--font-title"] = "var(--font-prose)";
	if (a.headingWeight) v["--wp-heading-weight"] = String(a.headingWeight);
	if (a.boldColor) v["--wp-ink-strong"] = a.boldColor;
	if (a.italicColor) v["--wp-ink-italic"] = a.italicColor;
	return v;
}

type StyleLike = { setProperty(k: string, v: string): void; removeProperty(k: string): unknown };

/** Sets `next` on the style and removes every variable in `previous` that `next` leaves out. Returns the names now set. */
export function applyVars(style: StyleLike, previous: ReadonlySet<string>, next: Record<string, string>): Set<string> {
	for (const k of previous) if (!(k in next)) style.removeProperty(k);
	for (const [k, v] of Object.entries(next)) style.setProperty(k, v);
	return new Set(Object.keys(next));
}

type Listener = (s: ConsoleSettings) => void;
const listeners = new Set<Listener>();
/** The applier hears about a saved change at once, without waiting for a reload. */
export function onSettingsSaved(l: Listener): () => void {
	listeners.add(l);
	return () => { listeners.delete(l); };
}
export function emitSettingsSaved(s: ConsoleSettings): void {
	for (const l of listeners) l(s);
}
