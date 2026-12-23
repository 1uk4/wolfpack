"use client";
// Viz mode of the thread page (TH-01.36, TH-20.13): the owner's per-thread choice only counts while the viewer shows a view. The page that is in the
// mode publishes it for the floating bar and clears the choice when the viewer really closes.
import { useEffect, useRef } from "react";
import { setVizActive, useVizMode } from "../../../shared/chat-bar/viz-mode";
import { clearVizChoice } from "../model/viz-flow";
import { useViewer } from "../../../shared/viewer/viewer-store";

export function useViz(wolf: string, threadId: string, publish: boolean): { viz: boolean; choice: boolean; setChoice: (on: boolean) => void } {
  const [choice, setChoice] = useVizMode(wolf, threadId);
  const v = useViewer(wolf, threadId);
  const shown = v.open && v.stack.length > 0;
  const prev = useRef(shown);
  useEffect(() => {
    if (clearVizChoice(prev.current, shown, choice)) setChoice(false);
    prev.current = shown;
  }, [shown, choice, setChoice]);
  const viz = choice && shown;
  useEffect(() => {
    if (!publish || !viz || !wolf) return;
    setVizActive({ wolf, threadId });
    return () => setVizActive(null);
  }, [publish, viz, wolf, threadId]);
  return { viz, choice, setChoice };
}
