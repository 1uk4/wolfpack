"use client";
// The desktop shell's window chrome. In Electron the header bands become the window's drag surface and keep clear of the traffic lights
// (the .wp-electron / .wp-drag / .wp-lights-gutter rules in globals.css), and the lights stay a fixed physical size while the page zooms,
// so their gutters divide by --wp-zoom. The preload bridge (`window.wolfpack`) supplies the platform and the zoom; in a browser this does nothing.
import { useEffect, useState } from "react";

export interface DesktopBridge {
  platform?: string;
  onZoom?: (cb: (factor: number) => void) => () => void;
  getZoom?: () => Promise<number>;
  /** Ask the desktop shell to widen the window to the sidebar threshold. */
  expandWindow?: () => void;
  /** Hand a notification to the desktop main process (it shows it only while the window is unfocused, once per `key`; `always` skips the focus check). */
  notify?: (n: { key: string; title: string; body: string; href: string; always?: boolean }) => void;
  /** The OS notification was clicked: main focused the window; open this href. */
  onNavigate?: (cb: (href: string) => void) => () => void;
}

export const desktopBridge = (): DesktopBridge | undefined => (typeof window === "undefined" ? undefined : (window as { wolfpack?: DesktopBridge }).wolfpack);

const inElectron = (): boolean => typeof navigator !== "undefined" && navigator.userAgent.includes("Electron");

export function useElectronChrome(): void {
  useEffect(() => {
    if (!inElectron()) return;
    const root = document.documentElement;
    root.classList.add("wp-electron");
    root.dataset.wpPlatform = desktopBridge()?.platform ?? "";
    const setZoom = (factor: number) => root.style.setProperty("--wp-zoom", String(factor));
    const off = desktopBridge()?.onZoom?.(setZoom);
    void desktopBridge()
      ?.getZoom?.()
      .then(setZoom, () => undefined);
    return () => off?.();
  }, []);
}

/** Below this width the sidebar would squeeze the page under the window floor (640 + the 288 sidebar), so the desktop shell closes it. Mirrors electron/main.cjs. */
export const SIDEBAR_AUTOCLOSE = 928;

/** True while the desktop window is narrower than the sidebar threshold. Always false in a browser: a narrow tab opens the sidebar if asked. */
export function useNarrowWindow(): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    if (!inElectron()) return;
    const on = () => setNarrow(window.innerWidth < SIDEBAR_AUTOCLOSE);
    on();
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return narrow;
}

/** Widen the desktop window to the sidebar threshold (nothing in a browser). */
export const expandWindow = (): void => desktopBridge()?.expandWindow?.();

/** True in the macOS desktop app, where the native window buttons sit over the top-left of the page. False in a browser and on other platforms. */
export function useMacWindowButtons(): boolean {
  const [mac, setMac] = useState(() => typeof window !== "undefined" && inElectron() && desktopBridge()?.platform === "darwin");
  useEffect(() => setMac(inElectron() && desktopBridge()?.platform === "darwin"), []);
  return mac;
}
