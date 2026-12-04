"use client";
// The desktop shell's window chrome. In Electron the header bands become the window's drag surface and keep clear of the traffic lights
// (the .wp-electron / .wp-drag / .wp-lights-gutter rules in globals.css), and the lights stay a fixed physical size while the page zooms,
// so their gutters divide by --wp-zoom. The preload bridge (`window.wolfpack`) supplies the platform and the zoom; in a browser this does nothing.
import { useEffect } from "react";

export interface DesktopBridge {
	platform?: string;
	onZoom?: (cb: (factor: number) => void) => () => void;
	getZoom?: () => Promise<number>;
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
		void desktopBridge()?.getZoom?.().then(setZoom, () => undefined);
		return () => off?.();
	}, []);
}
