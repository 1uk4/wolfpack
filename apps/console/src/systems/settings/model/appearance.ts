// Value rules for the appearance settings: parse what the owner typed, and derive the dark palette from one background colour.

export type Parsed<T> = { ok: true; value: T | null } | { ok: false; error: string };

export const DEFAULT_SIZE = 16;
export const DEFAULT_WEIGHT = 600;

const SIZE_RANGE = [12, 24] as const;
const WEIGHT_RANGE = [100, 900] as const;

/** `#rgb` or `#rrggbb` (any case) becomes `#rrggbb` in lower case. Empty means unset. */
export function parseHex(input: string): Parsed<string> {
  const text = input.trim();
  if (text === "") return { ok: true, value: null };
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text);
  const hex = m?.[1];
  if (!hex) return { ok: false, error: "must be a #hex colour" };
  const digits = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
  return { ok: true, value: `#${digits.toLowerCase()}` };
}

function parseBounded(input: string, [lo, hi]: readonly [number, number]): Parsed<number> {
  const text = input.trim();
  if (text === "") return { ok: true, value: null };
  const n = Number(text);
  if (!Number.isFinite(n)) return { ok: false, error: "must be a number" };
  return { ok: true, value: Math.min(hi, Math.max(lo, Math.round(n))) };
}

export function parseSize(input: string): Parsed<number> {
  return parseBounded(input, SIZE_RANGE);
}

export function parseWeight(input: string): Parsed<number> {
  return parseBounded(input, WEIGHT_RANGE);
}

/** Lifts every channel of `bg` by `by`, capped at 255. */
function lift(bg: string, by: number): string {
  const channels = [1, 3, 5].map((i) => Math.min(255, parseInt(bg.slice(i, i + 2), 16) + by));
  return `#${channels.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

/** The theme variables that follow the background colour in the dark theme. */
export function darkPalette(bg: string): Record<string, string> {
  const raised = lift(bg, 8);
  const border = lift(bg, 47);
  return {
    "--background": bg,
    "--primary-foreground": bg,
    "--card": raised,
    "--popover": raised,
    "--secondary": raised,
    "--muted": raised,
    "--accent": lift(bg, 22),
    "--border": border,
    "--input": border,
  };
}
