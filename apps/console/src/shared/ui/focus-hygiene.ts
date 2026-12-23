/** Drop focus after a mouse click so the next Enter does not re-activate the control; keyboard activation (detail 0) keeps focus. */
export function blurAfterPointerClick(e: { detail: number; currentTarget: { blur: () => void } }): void {
  if (e.detail > 0) e.currentTarget.blur();
}
