"use client";
import { useState } from "react";
import type { SystemManifest } from "../manifest";
import { threadRouteOf } from "./bar-thread";

export type Slide = "forward" | "back" | undefined;

/** Which way the last route change went between the thread list and a thread; globals.css slides the content on a phone. */
export function useSlide(route: string, systems: readonly SystemManifest[]): Slide {
  const [last, setLast] = useState<{ route: string; slide: Slide }>({ route, slide: undefined });
  if (last.route === route) return last.slide;
  const list = systems.find((s) => s.id === "thread")?.routes[0]?.path;
  const isList = (r: string) => r.split("?")[0] === list && threadRouteOf(r, systems) === null;
  const isThread = (r: string) => threadRouteOf(r, systems) !== null;
  const slide = isList(last.route) && isThread(route) ? "forward" : isThread(last.route) && isList(route) ? "back" : undefined;
  setLast({ route, slide });
  return slide;
}
