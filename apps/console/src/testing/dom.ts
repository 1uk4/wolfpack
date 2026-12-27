/** Installs a linkedom document and a stubbable matchMedia on globalThis. Import before any module that touches the DOM. */
import React from "react";
import { parseHTML } from "linkedom";
import { installRadixDom } from "./radix-dom.ts";

(globalThis as Record<string, unknown>).React = React;
const dom = parseHTML("<html><body></body></html>");
let wide = false;
const listeners = new Set<() => void>();
const matchMedia = (query: string) => ({
  get matches() {
    return /min-width:\s*768/.test(query) ? wide : false;
  },
  media: query,
  addEventListener: (_: string, fn: () => void) => void listeners.add(fn),
  removeEventListener: (_: string, fn: () => void) => void listeners.delete(fn),
});
Object.assign(dom.window, { matchMedia });
// React feature-detects `input` events with `'oninput' in document`; linkedom lacks it, so React would wait for IE-style polyfill events.
(dom.document as unknown as Record<string, unknown>).oninput = null;
Object.assign(globalThis, { window: dom.window, document: dom.document, matchMedia, IS_REACT_ACT_ENVIRONMENT: true });
for (const k of ["KeyboardEvent", "MouseEvent", "Event", "HTMLElement", "Node"] as const)
  (globalThis as Record<string, unknown>)[k] = (dom.window as unknown as Record<string, unknown>)[k];
installRadixDom(dom);

/** Switch the stubbed viewport between phone (<768px) and md+. */
export function setWide(value: boolean): void {
  wide = value;
  for (const fn of [...listeners]) fn();
}
export { dom };
