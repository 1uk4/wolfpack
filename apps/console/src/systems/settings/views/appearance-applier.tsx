"use client";
// Mounted in the shell, so the saved appearance applies at boot on every page. It sets CSS variables on <html> and the theme seam, and removes
// a variable a later save leaves out. A custom background applies in dark mode only (an explicit dark, or system on a dark device).
import { useEffect, useRef, type ReactNode } from "react";
import { useConsoleSettings } from "../hooks";
import { applyVars, appearanceVars, asSettings, onSettingsSaved, readAppearance, type ConsoleSettings } from "../model/console-settings";
import { applyThemePreference } from "../model/theme-seam";

export function AppearanceApplier(): ReactNode {
	const saved = useConsoleSettings().data;
	// What was applied survives a re-read of the saved settings, so a variable a later save leaves out is removed.
	const applied = useRef<{ set: Set<string>; last: ConsoleSettings }>({ set: new Set(), last: {} });
	useEffect(() => {
		let live = true;
		const media = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
		const apply = (s: ConsoleSettings) => {
			applied.current.last = s;
			const a = readAppearance(s);
			applyThemePreference(a.mode ?? "system");
			const dark = a.mode === "dark" || (a.mode === "system" && media?.matches === true);
			applied.current.set = applyVars(document.documentElement.style, applied.current.set, appearanceVars(a, dark));
		};
		const off = onSettingsSaved((s) => { if (live) apply(asSettings(s)); });
		const again = () => apply(applied.current.last);
		media?.addEventListener?.("change", again);
		if (saved) apply(saved);
		return () => { live = false; off(); media?.removeEventListener?.("change", again); };
	}, [saved]);
	return null;
}
