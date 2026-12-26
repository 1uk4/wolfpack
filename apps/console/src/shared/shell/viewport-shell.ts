/** Phone shell size above the on-screen keyboard (pure). iOS keeps the layout viewport full height under the keyboard, so the fixed
 *  shell is sized from the visual viewport instead; globals.css reads --wp-vvh / --wp-vvt. */

/** Smallest gap between the layout height and the visual viewport that counts as an open keyboard. iOS keyboards are 250px+;
 *  a smaller gap is browser chrome or a stale value left after the keyboard closed, and must not shrink the shell. */
const KEYBOARD_MIN_GAP = 150;

/** Height the phone shell takes, px, or null for "use 100dvh". Only an open keyboard shrinks it. */
export function keyboardShellHeight(vv: { height: number } | null | undefined, innerHeight: number): number | null {
  if (!vv) return null;
  const h = Math.max(0, Math.round(vv.height));
  return innerHeight - h >= KEYBOARD_MIN_GAP ? h : null;
}

/** Top offset of the shell, px: while the keyboard is open iOS pans the visual viewport (offsetTop > 0), and a fixed shell at top:0 would
 *  sit partly off-screen with its composer under the keyboard. 0 otherwise. */
export function keyboardShellTop(vv: { height: number; offsetTop: number } | null | undefined, innerHeight: number): number {
  if (!vv || keyboardShellHeight(vv, innerHeight) === null) return 0;
  return Math.max(0, Math.round(vv.offsetTop));
}
