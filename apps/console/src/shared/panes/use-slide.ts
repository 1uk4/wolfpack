"use client";
import { useCallback, useEffect, useState } from "react";
import type { SystemManifest } from "../manifest";
import { threadRouteOf } from "./bar-thread";

export type Slide = "forward" | "back" | undefined;
const UNANIMATED_MS = 1000;

/** Which way the last route change went between the thread list and a thread; globals.css slides the content on a phone. */
export function useSlide(route: string, systems: readonly SystemManifest[]): [Slide, () => void] {
  const [last, setLast] = useState<{ route: string; slide: Slide }>({ route, slide: undefined });
  const done = useCallback(() => setLast((l) => (l.slide ? { route: l.route, slide: undefined } : l)), []);
  useEffect(() => {
    if (!last.slide) return;
    const t = setTimeout(done, UNANIMATED_MS);
    return () => clearTimeout(t);
  }, [last, done]);
  if (last.route === route) return [last.slide, done];
  const list = systems.find((s) => s.id === "thread")?.routes[0]?.path;
  const isList = (r: string) => r.split("?")[0] === list && threadRouteOf(r, systems) === null;
  const isThread = (r: string) => threadRouteOf(r, systems) !== null;
  const slide = isList(last.route) && isThread(route) ? "forward" : isThread(last.route) && isList(route) ? "back" : undefined;
  setLast({ route, slide });
  return [slide, done];
}
