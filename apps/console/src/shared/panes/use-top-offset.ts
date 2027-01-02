import { useLayoutEffect, useState } from "react";
import { subscribeWindowActive, windowActive } from "../ui/window-active";

const BACKSTOP_MS = 1000;

/** How far the page root sits below the top of the document (a shell banner pushes it down). No per-frame loop: re-read when something above or around it changes. */
export function useTopOffset(active: boolean): [(el: HTMLElement | null) => void, number] {
  const [top, setTop] = useState(0);
  const [el, setEl] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!el || !active) return;
    const measure = () => {
      // The phone shell is fixed, so the page's place in it ignores window scroll: iOS scrolls the window behind it while the keyboard is open.
      const shell = el.closest("[data-wp-shell]");
      const from = shell && getComputedStyle(shell).position === "fixed" ? shell.getBoundingClientRect().top : -window.scrollY;
      setTop(Math.max(0, Math.round(el.getBoundingClientRect().top - from)));
    };
    const moved = (e: Event) => {
      const t = e.target as Node;
      if (t === (document as Node) || t.contains?.(el)) measure();
    };
    const sizes = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    const Mutations = window.MutationObserver;
    const changes = Mutations
      ? new Mutations(() => {
          watch();
          measure();
        })
      : null;
    const watch = () => {
      sizes?.disconnect();
      changes?.disconnect();
      for (let node: Element | null = el; node; node = node.parentElement) {
        sizes?.observe(node);
        if (node.parentElement) changes?.observe(node.parentElement, { childList: true, attributes: true });
        for (let before = node.previousElementSibling; before; before = before.previousElementSibling) {
          sizes?.observe(before);
          changes?.observe(before, { attributes: true });
        }
      }
    };
    let backstop: ReturnType<typeof setInterval> | undefined;
    const rest = () => {
      clearInterval(backstop);
      backstop = undefined;
      if (!windowActive()) return;
      measure();
      backstop = setInterval(measure, BACKSTOP_MS);
    };
    watch();
    measure();
    rest();
    const unsubscribe = subscribeWindowActive(rest);
    const events = ["scroll", "transitionend", "animationend"] as const;
    for (const name of events) window.addEventListener(name, moved, true);
    window.addEventListener("resize", measure);
    return () => {
      sizes?.disconnect();
      changes?.disconnect();
      clearInterval(backstop);
      unsubscribe();
      for (const name of events) window.removeEventListener(name, moved, true);
      window.removeEventListener("resize", measure);
    };
  }, [el, active]);
  return [setEl, top];
}
