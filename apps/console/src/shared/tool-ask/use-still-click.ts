"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from "react";

const STILL_MS = 1000;
const TOLERANCE_PX = 2;
const FRAME_GAP_MS = 250;
const NOTE_MS = 4000;
const INSET_PX = 4;

const uncovered = (b: HTMLElement, r: DOMRect): string => {
  if (typeof document.elementFromPoint !== "function") return "";
  if (r.top + r.height <= 0 || r.left + r.width <= 0 || r.top >= globalThis.innerHeight || r.left >= globalThis.innerWidth) return "off";
  const xs = [r.left + INSET_PX, r.left + r.width - INSET_PX];
  const ys = [r.top + INSET_PX, r.top + r.height - INSET_PX];
  const points: [number, number][] = [[r.left + r.width / 2, r.top + r.height / 2], ...xs.flatMap((x) => ys.map((y): [number, number] => [x, y]))];
  return points.map(([x, y]) => (b.contains(document.elementFromPoint(x, y)) ? "1" : "0")).join("");
};

const placeOf = (box: HTMLElement | null): { rects: number[]; hits: string } => {
  const view = globalThis.visualViewport;
  const buttons = [...(box?.querySelectorAll("button") ?? [])].map((b) => ({ b, r: b.getBoundingClientRect() }));
  return {
    rects: buttons.flatMap(({ r }) => [r.left - (view?.offsetLeft ?? 0), r.top - (view?.offsetTop ?? 0), r.width, r.height]),
    hits: buttons.map(({ b, r }) => uncovered(b, r)).join(),
  };
};

export function useStillClick(active: boolean): { box: RefObject<HTMLDivElement | null>; moved: boolean; accepts: (e: MouseEvent) => boolean } {
  const box = useRef<HTMLDivElement>(null);
  const seen = useRef<{ place: ReturnType<typeof placeOf>; since: number; at: number } | null>(null);
  const [moved, setMoved] = useState(false);
  const note = useRef<ReturnType<typeof setTimeout>>(undefined);
  const look = useCallback(() => {
    const now = performance.now();
    const place = placeOf(box.current);
    const last = seen.current;
    const same =
      last &&
      now - last.at <= FRAME_GAP_MS &&
      last.place.hits === place.hits &&
      last.place.rects.length === place.rects.length &&
      place.rects.every((v, i) => Math.abs(v - last.place.rects[i]!) <= TOLERANCE_PX);
    const next = same ? { ...last, at: now } : { place, since: now, at: now };
    seen.current = next;
    return next;
  }, []);
  useLayoutEffect(() => {
    if (!active) return;
    let frame = 0;
    const follow = () => {
      look();
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => {
      cancelAnimationFrame(frame);
      seen.current = null;
    };
  }, [active, look]);
  useEffect(() => () => clearTimeout(note.current), []);
  const accepts = (e: MouseEvent): boolean => {
    if (e.detail === 0 && !(e.nativeEvent as PointerEvent).pointerType) return true;
    const { since } = look();
    if (Math.min(e.timeStamp, performance.now()) - since >= STILL_MS) return true;
    setMoved(true);
    clearTimeout(note.current);
    note.current = setTimeout(() => setMoved(false), NOTE_MS);
    return false;
  };
  return { box, moved, accepts };
}
