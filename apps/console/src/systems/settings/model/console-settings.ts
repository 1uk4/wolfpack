// The `console.settings` pref: the saved object, how its appearance part is read, and the CSS variables that part sets.
import { darkPalette, parseHex, parseSize, parseWeight } from "./appearance";
import type { ThemePreference } from "./theme-seam";

export interface Appearance {
  mode: ThemePreference;
  background: string | null;
  fontFamily: string | null;
  proseFontSize: number | null;
  sessionNameSerif: boolean;
  /** Animations on (default). Off follows a calmer, still style; either way it overrides the OS reduced-motion flag. */
  motion: boolean;
  headingWeight: number | null;
  boldColor: string | null;
  italicColor: string | null;
}

export type ConsoleSettings = Record<string, unknown>;

export const MODES: readonly ThemePreference[] = ["system", "light", "dark"];

const FALLBACK_STACK = "var(--font-inter), ui-sans-serif, system-ui, sans-serif";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Anything that is not an object counts as an empty settings object. */
export function asSettings(v: unknown): ConsoleSettings {
  return isRecord(v) ? (v as ConsoleSettings) : {};
}

function colourOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const p = parseHex(v);
  return p.ok ? p.value : null;
}

function numberOf(v: unknown, parse: (s: string) => { ok: boolean; value?: number | null }): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  const p = parse(String(v));
  return p.ok ? (p.value ?? null) : null;
}

export function readAppearance(s: ConsoleSettings): Appearance {
  const raw = isRecord(s.appearance) ? s.appearance : {};
  const mode = MODES.find((m) => m === raw.mode) ?? "system";
  return {
    mode,
    background: colourOf(raw.background),
    fontFamily: typeof raw.fontFamily === "string" && raw.fontFamily.trim() !== "" ? raw.fontFamily : null,
    proseFontSize: numberOf(raw.proseFontSize, parseSize),
    sessionNameSerif: typeof raw.sessionNameSerif === "boolean" ? raw.sessionNameSerif : true,
    motion: typeof raw.motion === "boolean" ? raw.motion : true,
    headingWeight: numberOf(raw.headingWeight, parseWeight),
    boldColor: colourOf(raw.boldColor),
    italicColor: colourOf(raw.italicColor),
  };
}

/** The CSS variables an appearance record sets. The background palette applies only in the dark theme. */
export function appearanceVars(a: Appearance, dark: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  if (dark && a.background) Object.assign(out, darkPalette(a.background));
  if (a.fontFamily) out["--font-prose"] = `"${a.fontFamily.replace(/["\\]/g, "")}", ${FALLBACK_STACK}`;
  if (a.proseFontSize) out["--wp-prose-size"] = `${a.proseFontSize}px`;
  if (!a.sessionNameSerif) out["--font-title"] = "var(--font-prose)";
  if (a.headingWeight) out["--wp-heading-weight"] = String(a.headingWeight);
  if (a.boldColor) out["--wp-ink-strong"] = a.boldColor;
  if (a.italicColor) out["--wp-ink-italic"] = a.italicColor;
  return out;
}

export interface StyleLike {
  setProperty(name: string, value: string): void;
  removeProperty(name: string): unknown;
}

/** Sets `next`, removes what `previous` set and `next` no longer has, and returns the names now applied. */
export function applyVars(style: StyleLike, previous: ReadonlySet<string>, next: Record<string, string>): Set<string> {
  for (const name of previous) if (!(name in next)) style.removeProperty(name);
  for (const [name, value] of Object.entries(next)) style.setProperty(name, value);
  return new Set(Object.keys(next));
}

type Listener = (s: ConsoleSettings) => void;
const listeners = new Set<Listener>();

export function onSettingsSaved(l: Listener): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}

export function emitSettingsSaved(s: ConsoleSettings): void {
  for (const l of [...listeners]) l(s);
}
