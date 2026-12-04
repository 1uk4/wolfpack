"use client";
import { useMemo } from "react";
import { useRuntime } from "../../../shared/app/app";
import { createGraphPrefs } from "../api/prefs";
import { GraphSettingsPanel } from "./GraphSettingsPanel";
import { useRenderSettings } from "./use-render-settings";

/** The Graph section of the Settings page: the same switches as the map gear, on the same saved settings. */
export function GraphSettingsSection() {
	const rt = useRuntime();
	const prefs = useMemo(() => createGraphPrefs(rt.client.prefs), [rt]);
	const { settings, changeSettings } = useRenderSettings(prefs);
	return <GraphSettingsPanel settings={settings} changeSettings={changeSettings} />;
}
