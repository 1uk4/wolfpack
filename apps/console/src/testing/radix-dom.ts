/** The few browser pieces Radix menus need that linkedom lacks (portal, popper, scroll lock, custom events). Call once after installing `window`/`document` on globalThis. */
export function installRadixDom(dom: { window: unknown }): void {
  const win = dom.window as Record<string, unknown>;
  const g = globalThis as Record<string, unknown>;
  class Noop {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  if (!win.getComputedStyle)
    win.getComputedStyle = () => ({
      getPropertyValue: () => "",
      paddingRight: "0px",
      marginRight: "0px",
      marginLeft: "0px",
      paddingLeft: "0px",
      marginTop: "0px",
      paddingTop: "0px",
      display: "block",
      animationName: "none",
    });
  g.getComputedStyle = win.getComputedStyle;
  if (!g.DOMRect)
    g.DOMRect = class {
      x = 0;
      y = 0;
      width = 0;
      height = 0;
      top = 0;
      left = 0;
      right = 0;
      bottom = 0;
    };
  // Radix dispatches custom events through the document; Node's own Event has no linkedom event path, so use linkedom's.
  for (const k of ["Element", "KeyboardEvent", "CustomEvent", "Event", "MouseEvent", "HTMLElement", "Node", "Document"]) if (win[k]) g[k] = win[k];
  if (!g.NodeFilter) g.NodeFilter = win.NodeFilter ?? { FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3, SHOW_ELEMENT: 1 };
  if (!g.MutationObserver) g.MutationObserver = Noop;
  if (!g.ResizeObserver) g.ResizeObserver = Noop;
}
