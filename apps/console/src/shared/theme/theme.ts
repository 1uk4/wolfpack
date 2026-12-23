export type ThemePreference = "system" | "light" | "dark";

/** "system" follows the device (no attribute); "light" and "dark" force a palette through html[data-theme]. */
export function applyThemePreference(pref: ThemePreference): void {
  const html = document.documentElement;
  if (pref === "system") html.removeAttribute("data-theme");
  else html.setAttribute("data-theme", pref);
}
