/** Keeps the literal stops as a fixed-length tuple, so the first stop is a number and never undefined. */
const stops = <T extends readonly number[]>(...values: T): T => values;

/** Each ladder has 11 stops and its default sits at index 5; a slider moves along the stops by index. */
export const NODE_SIZE_LADDER = stops(0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12);
export const EDGE_WIDTH_LADDER = stops(0.1, 0.2, 0.4, 0.6, 0.8, 1, 1.5, 2, 3, 4, 6);
export const LABEL_SIZE_LADDER = stops(0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16);
export const CLUSTER_LABEL_SIZE_LADDER = stops(7, 8, 9, 10, 12, 14, 16, 18, 20, 24, 28);
export const LABEL_ZOOM_LADDER = stops(0.125, 0.175, 0.25, 0.35, 0.45, 0.5, 0.75, 1, 1.5, 2, 3);
export const REGION_DILATION_LADDER = stops(4, 5, 7.5, 10, 15, 20, 30, 40, 60, 80, 120);
export const REGION_BLUR_LADDER = stops(10, 15, 20, 25, 30, 40, 50, 60, 80, 100, 120);
export const REGION_EDGE_ALPHA_LADDER = stops(0.025, 0.05, 0.075, 0.1, 0.15, 0.2, 0.3, 0.4, 0.6, 0.8, 1);
/** Region bitmap sizes (px along the longest side). */
export const BITMAP_OPTIONS = stops(128, 192, 256, 384, 512);
/** The name the console and the settings panel import. */
export const REGION_BITMAP_OPTIONS = BITMAP_OPTIONS;

/** Index of the stop nearest `value`; a tie goes to the lower stop, values outside the ladder to its end. */
export function ladderIndex(value: number, scale: readonly number[]): number {
  let best = 0;
  for (let i = 1; i < scale.length; i++) {
    if (Math.abs(scale[i]! - value) < Math.abs(scale[best]! - value)) best = i;
  }
  return best;
}

/** The stop nearest `value`. */
export function snapToLadder(value: number, scale: readonly number[]): number {
  return scale[ladderIndex(value, scale)]!;
}

/** Slider position 0-100 of a stop: its index times 10 (for 11 stops). */
export function toLadderPosition(value: number, scale: readonly number[]): number {
  return ladderIndex(value, scale) * 10;
}

/** The stop for a slider position, clamped to the ends. */
export function fromLadderPosition(position: number, scale: readonly number[]): number {
  const i = Math.min(Math.max(Math.round(position / 10), 0), scale.length - 1);
  return scale[i]!;
}

/** The label zoom as a multiple of the default: 0.5 reads "1×". */
export function labelZoomDisplay(zoom: number): string {
  return `${Math.round((zoom / 0.5) * 100) / 100}×`;
}
