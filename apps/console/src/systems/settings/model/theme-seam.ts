// The theme seam. F17b owns the real `applyThemePreference` (src/shared/theme/theme.ts, not on this branch yet). This stub has the same name, so
// swapping it in is a one-line re-export. Never toggle class="dark".
//
// DARK-ONLY until light mode ships (decision 0114): every preference, "light" and "system" included, lands on html[data-theme="dark"], so a
// light device or a stored "light" can never paint the frame light. When light mode ships, restore the old body: "system" deletes the
// attribute (the shell's dark variant then follows the device) and "light"/"dark" set it.
export type ThemePreference = "system" | "light" | "dark";

export function applyThemePreference(_pref: ThemePreference, root: { dataset: Record<string, string | undefined> } = document.documentElement): void {
  root.dataset.theme = "dark";
}
