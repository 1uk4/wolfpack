"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { GraphPrefs } from "../api";
import { DEFAULT_RENDER_SETTINGS, type GraphRenderSettings } from "../model/render-settings";

type Update = (cur: GraphRenderSettings) => GraphRenderSettings;

/** The render settings: defaults at once, then the stored ones; a change is shown at once and written through the prefs. A change made before the stored ones arrive is replayed on them. */
export function useRenderSettings(prefs: GraphPrefs): { settings: GraphRenderSettings; changeSettings: (update: Update) => void } {
  const [settings, setSettings] = useState<GraphRenderSettings>(DEFAULT_RENDER_SETTINGS);
  const loaded = useRef(false);
  const early = useRef<Update[]>([]);
  useEffect(() => {
    let gone = false;
    loaded.current = false;
    early.current = [];
    const settle = () => {
      loaded.current = true;
      early.current = [];
    };
    void prefs.loadRenderSettings().then(
      (s) => {
        if (gone) return;
        const queued = early.current;
        settle();
        setSettings(queued.reduce((acc, u) => u(acc), s));
      },
      () => {
        if (!gone) settle();
      },
    );
    return () => {
      gone = true;
    };
  }, [prefs]);
  const changeSettings = useCallback(
    (update: Update) => {
      if (!loaded.current) early.current.push(update);
      setSettings((cur) => update(cur));
      void prefs.changeRenderSettings(update);
    },
    [prefs],
  );
  return { settings, changeSettings };
}
