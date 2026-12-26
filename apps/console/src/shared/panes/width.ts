/** Default open width of a pane view (work-wolfpack-royiEMw). Pure, except the small override mirror at the bottom. */
import type { PaneSizing, SystemManifest } from "../manifest";
import { clampRatio } from "./layout";
import { resolvePaneRoute } from "./resolve";

export type PaneWidth = PaneSizing["width"];
/** Settings overrides, by route path (`/work`). */
export type WidthOverrides = Record<string, PaneWidth>;

/** Wide views take the rest: half of the area. */
export const WIDE: PaneSizing = { width: { ratio: 0.5 }, min: 320 };
/** Memory and status open like the old right-hand sidebar (`w-80` in components/shell/panel-host.tsx = 320px). */
export const NARROW: PaneSizing = { width: { px: 320 }, min: 240, max: 480 };

/** The share of the area a pane view takes when it opens: override > manifest width > 50%, px turned into a share of `area`, then min/max and the ratio bounds. */
export function openShare(path: string, sizing: PaneSizing | undefined, overrides: WidthOverrides, area: number): number {
  const w = overrides[path] ?? sizing?.width ?? { ratio: 0.5 };
  let share = "px" in w ? (area > 0 ? w.px / area : 0.5) : w.ratio;
  if (area > 0) {
    if (sizing?.min !== undefined) share = Math.max(share, sizing.min / area);
    if (sizing?.max !== undefined) share = Math.min(share, sizing.max / area);
  }
  return clampRatio(share);
}

/** The first pane's ratio when `route` opens as the second pane. */
export function ratioForOpen(route: string, systems: readonly SystemManifest[], overrides: WidthOverrides, area: number): number {
  const r = resolvePaneRoute(route, systems);
  const share = r.kind === "route" ? openShare(r.route.path, r.route.pane, overrides, area) : 0.5;
  return clampRatio(1 - share);
}

/** A stored value as overrides; wrong shapes are dropped. */
export function readOverrides(v: unknown): WidthOverrides {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return {};
  const out: WidthOverrides = {};
  for (const [k, w] of Object.entries(v)) {
    const o = w as { px?: unknown; ratio?: unknown } | null;
    if (o && typeof o.px === "number" && o.px > 0 && Number.isFinite(o.px)) out[k] = { px: o.px };
    else if (o && typeof o.ratio === "number" && o.ratio > 0 && o.ratio < 1) out[k] = { ratio: o.ratio };
  }
  return out;
}

/** Parses "420", "420px" or "40%". Empty means no override (null). */
export function parseWidth(text: string): { ok: true; value: PaneWidth | null } | { ok: false; error: string } {
  const t = text.trim().toLowerCase();
  if (t === "") return { ok: true, value: null };
  const m = /^(\d+(?:\.\d+)?)\s*(px|%)?$/.exec(t);
  if (!m) return { ok: false, error: "Use pixels (420) or a percent (40%)." };
  const n = Number(m[1]);
  if (m[2] === "%") return n >= 15 && n <= 85 ? { ok: true, value: { ratio: n / 100 } } : { ok: false, error: "A percent between 15 and 85." };
  return n >= 120 && n <= 4000 ? { ok: true, value: { px: n } } : { ok: false, error: "Pixels between 120 and 4000." };
}

export function formatWidth(w: PaneWidth): string {
  return "px" in w ? `${w.px}px` : `${Math.round(w.ratio * 100)}%`;
}

/** Device mirror of the Settings override, so opening a pane needs no hub call. The hub setting `paneWidths` is the source; Settings writes both. */
export const WIDTHS_STORAGE_KEY = "wolfpack:pane-widths";
export function loadOverrides(): WidthOverrides {
  try {
    return readOverrides(JSON.parse(window.localStorage.getItem(WIDTHS_STORAGE_KEY) ?? "{}"));
  } catch {
    return {};
  }
}
export function mirrorOverrides(o: WidthOverrides): void {
  try {
    window.localStorage.setItem(WIDTHS_STORAGE_KEY, JSON.stringify(o));
  } catch {
    /* storage off: the hub copy still holds it */
  }
}
