"use client";
// TH-20.12: keeps `view=` in the hash in step with the viewer store. On mount a parsable param is merged into the store (a frame link also turns viz mode on once);
// afterwards each stack/open change is written back with history.replaceState, never a push, so Back leaves the thread.
import { useEffect, useRef } from "react";
import { setVizMode } from "../../../shared/chat-bar/viz-mode";
import { parseViewKey, viewKey } from "../../../shared/viewer/view-descriptor";
import { getViewerState, setViewerState, useViewer } from "../../../shared/viewer/viewer-store";
import { mergeOnLoad, nextHash, VIEW_PARAM } from "../model/viewer-url";

const readParam = (): string | null => new URLSearchParams(window.location.hash.split("?")[1] ?? "").get(VIEW_PARAM);

export function useViewerUrl(wolf: string, threadId: string): void {
  const { stack, open } = useViewer(wolf, threadId);
  const skip = useRef(false);
  useEffect(() => {
    const param = readParam();
    const merged = mergeOnLoad(getViewerState(wolf, threadId), param);
    if (!merged) return;
    skip.current = true;
    setViewerState(wolf, threadId, merged);
    if (param && parseViewKey(param)?.kind === "frame") setVizMode(wolf, threadId, true);
  }, [wolf, threadId]);
  const top = stack[stack.length - 1];
  const topKey = open && top ? viewKey(top) : null;
  useEffect(() => {
    if (skip.current) {
      skip.current = false;
      return;
    }
    if (readParam() === topKey) return;
    const next = nextHash(window.location.hash, topKey);
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}${next}`);
  }, [topKey]);
}
