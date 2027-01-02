"use client";

import { useEffect } from "react";
import { keyboardShellHeight, keyboardShellTop, layoutHeight } from "./viewport-shell";

const REVEAL_MS = 150;

/** Publishes --wp-vvh, --wp-vvt (the visible area above the on-screen keyboard) and data-keyboard on <html>, phones only; mounted once in the shell. */
export function useViewportVars(): void {
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(max-width: 767px)");
    const vv = window.visualViewport;
    const root = document.documentElement;
    const set = (name: string, value: string) => {
      if (root.style.getPropertyValue(name) === value) return; // skip no-op writes
      if (value) root.style.setProperty(name, value);
      else root.style.removeProperty(name);
    };
    let reveal: ReturnType<typeof setTimeout> | undefined;
    const apply = () => {
      const full = layoutHeight(window.innerHeight, root.clientHeight, vv?.scale);
      const h = mq.matches ? keyboardShellHeight(vv, full) : null;
      const top = mq.matches && vv ? keyboardShellTop(vv, full) : 0;
      set("--wp-vvh", h === null ? "" : `${h}px`); // no keyboard: no var, the shell is 100dvh
      set("--wp-vvt", top > 0 ? `${top}px` : "");
      const opened = h !== null && !root.hasAttribute("data-keyboard");
      root.toggleAttribute("data-keyboard", h !== null);
      if (!opened) return;
      // The shell just shrank, so a field inside a scrolling box can end up outside it: bring it back once the page has laid out.
      clearTimeout(reveal);
      reveal = setTimeout(() => document.activeElement?.scrollIntoView({ block: "nearest" }), REVEAL_MS);
    };
    apply();
    vv?.addEventListener("resize", apply);
    vv?.addEventListener("scroll", apply);
    mq.addEventListener("change", apply);
    // Rotation changes innerHeight without a visualViewport event on some iOS versions, and it settles a frame late.
    let raf = 0;
    const later = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(apply);
    };
    window.addEventListener("resize", later);
    window.addEventListener("orientationchange", later);
    return () => {
      clearTimeout(reveal);
      cancelAnimationFrame(raf);
      vv?.removeEventListener("resize", apply);
      vv?.removeEventListener("scroll", apply);
      mq.removeEventListener("change", apply);
      window.removeEventListener("resize", later);
      window.removeEventListener("orientationchange", later);
      root.style.removeProperty("--wp-vvh");
      root.style.removeProperty("--wp-vvt");
      root.removeAttribute("data-keyboard");
    };
  }, []);
}
