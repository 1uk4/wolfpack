/** Log-scaled slider: `min` sits at position 0, `max` at 100, the geometric middle at 50. */
export function toSliderPosition(value: number, min: number, max: number): number {
  if (!(value > 0)) return 0;
  const p = (100 * Math.log(value / min)) / Math.log(max / min);
  return Math.min(Math.max(p, 0), 100);
}

/** Inverse of toSliderPosition. */
export function fromSliderPosition(position: number, min: number, max: number): number {
  const p = Math.min(Math.max(position, 0), 100);
  return min * (max / min) ** (p / 100);
}

/** A log slider with an "off" end: 0 maps to position 0, any other value to position 1 or more. */
export function toOffSliderPosition(value: number, min: number, max: number): number {
  if (!(value > 0)) return 0;
  return Math.max(1, toSliderPosition(value, min, max));
}

/** Inverse of toOffSliderPosition: position 0 is off (0). */
export function fromOffSliderPosition(position: number, min: number, max: number): number {
  return position <= 0 ? 0 : fromSliderPosition(position, min, max);
}
