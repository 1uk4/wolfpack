// The theme seam. F17b owns the real `applyThemePreference` (src/shared/theme/theme.ts, not on this branch yet). This stub has the same name and
// the same effect, so swapping it in is a one-line re-export. It sets `html[data-theme]` to light or dark and removes it for system, so the
// shell's dark variant (globals.css) follows the device. Never toggle class="dark".
export type ThemePreference = "system" | "light" | "dark";

export function applyThemePreference(pref: ThemePreference, root: { dataset: Record<string, string | undefined> } = document.documentElement): void {
	if (pref === "system") delete root.dataset.theme;
	else root.dataset.theme = pref;
}

/** The Settings name for it. */
export const applyMode = applyThemePreference;
