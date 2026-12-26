// Pure: the colour a thread page paints (accent, accent text, canvas tint). No I/O, no React.
import { THREAD_COLORS, type ThreadColor } from "@wolfpack/protocol";

export interface ThreadAccent {
  key: ThreadColor;
  hex: string;
}

/** The keys the id hash picks from: the original eight, frozen so a thread's automatic colour never moves when the palette grows. */
const AUTO_KEYS: readonly ThreadColor[] = ["red", "orange", "yellow", "green", "teal", "blue", "purple", "pink"];

const isKey = (v: unknown): v is ThreadColor => typeof v === "string" && Object.prototype.hasOwnProperty.call(THREAD_COLORS, v);

/** FNV-1a over the id: stable across runs and machines. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** The thread's colour: the one set on it when it is a palette key, else one derived from the id (same id, same colour). */
export function threadAccent(id: string, set?: string | null): ThreadAccent {
  const key = isKey(set) ? set : AUTO_KEYS[hash(id) % AUTO_KEYS.length]!;
  return { key, hex: THREAD_COLORS[key] };
}

/** The thread fields the bar's colour needs; a thread row fits. */
export interface BarAccentSource {
  id: string;
  kind?: string;
  parentThreadId?: string;
  settings?: { color?: string | null } | undefined;
}

/**
 * The colour the floating bar paints for the attached thread: as threadAccent, except a sub-agent takes its parent's colour (the wolf's own colour
 * under a home thread, else the parent's id colour), as the old bar's useThreadColor did. A colour set on the sub-agent itself still wins.
 */
export function barAccent(thread: BarAccentSource, all: readonly BarAccentSource[], wolfColor?: string | null): ThreadAccent {
  const own = thread.settings?.color;
  if (thread.parentThreadId !== undefined && !isKey(own)) {
    const parent = all.find((t) => t.id === thread.parentThreadId);
    return threadAccent(thread.parentThreadId, parent?.kind === "home" ? (parent.settings?.color ?? wolfColor) : parent?.settings?.color);
  }
  return threadAccent(thread.id, own ?? wolfColor);
}

/** The name the owner sees for a palette key: its capitalised key, except teal, whose hex is lime green. */
export function colorLabel(key: ThreadColor): string {
  return key === "teal" ? "Lime" : key.charAt(0).toUpperCase() + key.slice(1);
}

/** Readable text on a thread colour (WCAG luminance): dark on light colours, white on dark ones. */
export function accentForeground(hex: string): string {
  const lin = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(1) + 0.7152 * lin(3) + 0.0722 * lin(5) > 0.18 ? "#0f141a" : "#ffffff";
}

/** The variables the page sets on its root: accent, text on it, and the canvas tint (one 5% layer over the background). */
export function threadCssVars(accent: ThreadAccent): Record<"--thread-accent" | "--thread-accent-foreground" | "--wp-canvas-bg", string> {
  return {
    "--thread-accent": accent.hex,
    "--thread-accent-foreground": accentForeground(accent.hex),
    "--wp-canvas-bg": `color-mix(in srgb, ${accent.hex} 5%, var(--background))`,
  };
}
