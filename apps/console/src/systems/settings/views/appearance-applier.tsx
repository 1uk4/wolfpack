"use client";
// Mounted in the shell, so the saved appearance applies at boot on every page. It sets CSS variables on <html> and the theme seam, and removes
// a variable a later save leaves out. A custom background applies in dark mode only (an explicit dark, or system on a dark device).
import { useEffect, type ReactNode } from "react";
import { useRuntime } from "../../../shared/app/app";
import { readConsoleSettings } from "../api";
import { applyVars, appearanceVars, asSettings, onSettingsSaved, readAppearance, type ConsoleSettings } from "../model/console-settings";
import { applyThemePreference } from "../model/theme-seam";
import { mirrorOverrides, readOverrides } from "../../../shared/panes/width";

export function AppearanceApplier(): ReactNode {
	const rt = useRuntime();
	useEffect(() => {
		let live = true;
		let set = new Set<string>();
		const apply = (s: ConsoleSettings) => {
			// Keep this browser's copy of the pane width overrides in step with the hub at boot, not only when Settings is opened.
			mirrorOverrides(readOverrides((s as { paneWidths?: unknown }).paneWidths));
			const a = readAppearance(s);
			// Dark-only until light mode ships (decision 0114): the stored mode (light, system, or unset) and the device's scheme are ignored.
			applyThemePreference("dark");
			const dark = true;
			set = applyVars(document.documentElement.style, set, appearanceVars(a, dark));
		};
		const off = onSettingsSaved((s) => { if (live) apply(asSettings(s)); });
		readConsoleSettings(rt.client.prefs).then((s) => { if (live) apply(s); }, (e) => console.warn(`settings: could not read the saved appearance: ${(e as Error).message}`));
		return () => { live = false; off(); };
	}, [rt]);
	return null;
}
