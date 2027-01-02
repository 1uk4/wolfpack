/** Phone shell size above the on-screen keyboard (pure): iOS keeps the layout full height under it, so the fixed shell follows the visual viewport. */

/** Smallest gap that counts as an open keyboard (iOS: 250px+). Less is browser chrome or a stale value and must not shrink the shell. */
const KEYBOARD_MIN_GAP = 150;

/** Full height to compare with: panning to a low field, iOS shrinks innerHeight too, but not the root's clientHeight. A pinch-zoomed page keeps innerHeight. */
export function layoutHeight(innerHeight: number, clientHeight: number, scale = 1): number {
  return scale > 1.01 ? innerHeight : Math.max(innerHeight, clientHeight);
}

/** Height the phone shell takes, px, or null for "use 100dvh". Only an open keyboard shrinks it. */
export function keyboardShellHeight(vv: { height: number } | null | undefined, innerHeight: number): number | null {
  if (!vv) return null;
  const h = Math.max(0, Math.round(vv.height));
  return innerHeight - h >= KEYBOARD_MIN_GAP ? h : null;
}

/** Top offset of the shell, px: with the keyboard open iOS pans the visual viewport, and a shell at top:0 would sit partly off-screen. 0 otherwise. */
export function keyboardShellTop(vv: { height: number; offsetTop: number } | null | undefined, innerHeight: number): number {
  if (!vv || keyboardShellHeight(vv, innerHeight) === null) return 0;
  return Math.max(0, Math.round(vv.offsetTop));
}
