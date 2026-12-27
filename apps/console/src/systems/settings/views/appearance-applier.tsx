"use client";
// Mounted once in the shell: paints the stored appearance onto the page, now and after every save. Renders nothing.
import { useEffect, useRef } from "react";
import { mirrorOverrides, readOverrides } from "../../../shared/panes/width";
import { loadOf } from "../../../shared/query/hooks";
import { useConsoleSettings } from "../hooks";
import { appearanceVars, applyVars, asSettings, onSettingsSaved, readAppearance, type ConsoleSettings } from "../model/console-settings";
import { applyThemePreference } from "../model/theme-seam";

export function AppearanceApplier(): null {
  const load = loadOf(useConsoleSettings());
  const applied = useRef<ReadonlySet<string>>(new Set());
  const stored = load.status === "ready" ? load.data : null;

  useEffect(() => {
    const paint = (settings: ConsoleSettings) => {
      const a = readAppearance(settings);
      document.documentElement.dataset.motion = a.motion ? "on" : "off"; // CSS in globals.css reads it; it overrides prefers-reduced-motion
      applyThemePreference("dark"); // dark only until light mode ships (decision 0114)
      applied.current = applyVars(document.documentElement.style, applied.current, appearanceVars(a, true));
    };
    if (stored) {
      paint(asSettings(stored));
      mirrorOverrides(readOverrides(asSettings(stored).paneWidths));
    }
    return onSettingsSaved(paint);
  }, [stored]);

  return null;
}
