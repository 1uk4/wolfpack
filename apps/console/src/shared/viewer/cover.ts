// A full-screen surface that stays in the React tree (nothing moves or remounts): everything beside its path up to the app root is made
// `inert`. The app root is the body's child, so portals on the body (menus, dialogs, toasts, the image viewer) stay usable.
let covers = 0;

/** True while something covers the app: global shortcuts that would act underneath stay quiet. */
export const isCovered = (): boolean => covers > 0;

/** Makes everything outside `el` unreachable, later siblings too (`data-above-cover` is exempt). Returns the undo, which restores only what it set. */
export function coverOutside(el: HTMLElement): () => void {
  const set = new Set<Element>();
  const path: Array<[HTMLElement, Element]> = [];
  for (let node: Element = el; node.parentElement && node.parentElement !== el.ownerDocument.body; node = node.parentElement)
    path.push([node.parentElement, node]);
  let done = false;
  const apply = () => {
    if (done) return; // a late observer callback must not cover again
    for (const [parent, keep] of path)
      for (const s of Array.from(parent.children)) {
        if (s === keep || s.hasAttribute("inert") || s.hasAttribute("data-above-cover")) continue;
        s.setAttribute("inert", "");
        set.add(s);
      }
  };
  apply();
  const Observer = el.ownerDocument.defaultView?.MutationObserver;
  const watch = Observer ? new Observer(apply) : null;
  for (const [parent] of path) watch?.observe(parent, { childList: true });
  covers++;
  return () => {
    done = true;
    covers--;
    watch?.disconnect();
    for (const s of set) s.removeAttribute("inert");
  };
}
