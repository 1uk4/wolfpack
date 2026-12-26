const GREY = "#888888";

// Light-palette fallbacks, the values of shared/theme/tokens.css. The static shell loads that sheet, so a token resolves there; these answer only where nothing can be read (no document or canvas: prerender, tests).
const TOKEN_FALLBACK: Record<string, string> = {
  "--wp-canvas-bg": "#f6f8fa",
  "--background": "#f6f8fa",
  "--foreground": "#0f1720",
  "--primary": "#0f766e",
  "--muted-foreground": "#596573",
  "--ring": "#596573",
};

/** An RGBA pixel as "#rrggbb"; `fallback` (grey) when nothing was painted (no pixel, or fully transparent). */
export function toHex(pixel: ArrayLike<number> | undefined, fallback: string = GREY): string {
  if (!pixel || pixel.length < 4 || pixel[3] === 0) return fallback;
  return `#${[0, 1, 2].map((i) => Math.round(pixel[i]!).toString(16).padStart(2, "0")).join("")}`;
}

const readCssVar = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name);

/** The first of these tokens the page defines (an unset variable reads as "" or whitespace), else the first one's fallback. */
export function firstTokenHex(names: readonly string[], read: (name: string) => string = readCssVar): string {
  const set = names.find((n) => {
    try {
      return read(n).trim() !== "";
    } catch {
      return false;
    }
  });
  return tokenHex(set ?? names[0]!, read);
}

/** A theme CSS variable (e.g. "--primary") as "#rrggbb": the browser paints it onto a 1x1 canvas, so any colour syntax resolves. */
export function tokenHex(name: string, read: (name: string) => string = readCssVar): string {
  const fallback = TOKEN_FALLBACK[name] ?? GREY;
  try {
    const css = read(name).trim();
    const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true } as CanvasRenderingContext2DSettings);
    if (!css || !ctx) return fallback;
    ctx.canvas.width = ctx.canvas.height = 1;
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    return toHex(ctx.getImageData(0, 0, 1, 1).data, fallback);
  } catch {
    return fallback;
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
