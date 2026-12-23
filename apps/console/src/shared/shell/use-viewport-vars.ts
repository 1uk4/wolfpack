"use client";

import { useEffect } from "react";
import { keyboardShellHeight, keyboardShellTop } from "./viewport-shell";

/** Publishes --wp-vvh and --wp-vvt (the visible area above the on-screen keyboard) on <html>, phones only; mounted once in the shell. */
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
    const apply = () => {
      const h = mq.matches ? keyboardShellHeight(vv, window.innerHeight) : null;
      const top = mq.matches && vv ? keyboardShellTop(vv, window.innerHeight) : 0;
      set("--wp-vvh", h === null ? "" : `${h}px`); // no keyboard: no var, the shell is 100dvh
      set("--wp-vvt", top > 0 ? `${top}px` : "");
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
      cancelAnimationFrame(raf);
      vv?.removeEventListener("resize", apply);
      vv?.removeEventListener("scroll", apply);
      mq.removeEventListener("change", apply);
      window.removeEventListener("resize", later);
      window.removeEventListener("orientationchange", later);
      root.style.removeProperty("--wp-vvh");
      root.style.removeProperty("--wp-vvt");
    };
  }, []);
}
