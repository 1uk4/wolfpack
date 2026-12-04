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
		let last: ConsoleSettings = {};
		const media = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
		const apply = (s: ConsoleSettings) => {
			last = s;
			// Keep this browser's copy of the pane width overrides in step with the hub at boot, not only when Settings is opened.
			mirrorOverrides(readOverrides((s as { paneWidths?: unknown }).paneWidths));
			const a = readAppearance(s);
			// Dark until light mode lands (F17e): an unset mode stays dark, like the owner's old console.
			const mode = a.mode ?? "dark";
			applyThemePreference(mode);
			const dark = mode === "dark" || (mode === "system" && media?.matches === true);
			set = applyVars(document.documentElement.style, set, appearanceVars(a, dark));
		};
		const off = onSettingsSaved((s) => { if (live) apply(asSettings(s)); });
		const again = () => apply(last);
		media?.addEventListener?.("change", again);
		readConsoleSettings(rt.client.prefs).then((s) => { if (live) apply(s); }, (e) => console.warn(`settings: could not read the saved appearance: ${(e as Error).message}`));
		return () => { live = false; off(); media?.removeEventListener?.("change", again); };
	}, [rt]);
	return null;
}
