"use client";
// Mounted in the shell, so the saved appearance applies at boot on every page. It sets CSS variables on <html> and the theme seam, and removes
// a variable a later save leaves out. A custom background applies in dark mode only (an explicit dark, or system on a dark device).
import { useEffect, useRef, type ReactNode } from "react";
import { useConsoleSettings } from "../hooks";
import { applyVars, appearanceVars, asSettings, onSettingsSaved, readAppearance, type ConsoleSettings } from "../model/console-settings";
import { applyThemePreference } from "../model/theme-seam";
import { mirrorOverrides, readOverrides } from "../../../shared/panes/width";

export function AppearanceApplier(): ReactNode {
	const saved = useConsoleSettings().data;
	// What was applied survives a re-read of the saved settings, so a variable a later save leaves out is removed.
	const applied = useRef<{ set: Set<string>; last: ConsoleSettings }>({ set: new Set(), last: {} });
	useEffect(() => {
		let live = true;
		const apply = (s: ConsoleSettings) => {
			applied.current.last = s;
			// Keep this browser's copy of the pane width overrides in step with the hub at boot, not only when Settings is opened.
			mirrorOverrides(readOverrides((s as { paneWidths?: unknown }).paneWidths));
			const a = readAppearance(s);
			// Dark-only until light mode ships (decision 0114): the stored mode (light, system, or unset) and the device's scheme are ignored.
			applyThemePreference("dark");
			applied.current.set = applyVars(document.documentElement.style, applied.current.set, appearanceVars(a, true));
		};
		const off = onSettingsSaved((s) => { if (live) apply(asSettings(s)); });
		if (saved) apply(saved);
		return () => { live = false; off(); };
	}, [saved]);
	return null;
}
