"use client";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { NeedsYouItem } from "@wolfpack/protocol";
import { noticeKey } from "../../../shared/shell/needs-you-model";

/** How long without a click before a settled row leaves from under the pointer, or from a touch screen. */
const PAUSE_MS = 4000;
/** The same with the pointer off the list: long enough to read what happened. */
const AWAY_MS = 1500;

const order = (a: NeedsYouItem, b: NeedsYouItem): number => Date.parse(a.raisedAt) - Date.parse(b.raisedAt) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/**
 * The hub's list, plus the rows it has dropped that must not vanish yet, so nothing slides under the pointer. `live` null: no answer to compare.
 * `gone` holds the notice keys the hub no longer lists; `props` go on the element around the list.
 */
export function useHeldRows(live: readonly NeedsYouItem[] | null) {
  const store = useRef(new Map<string, NeedsYouItem>()).current;
  const [, drop] = useState(0);
  const [over, setOver] = useState(false);
  const [touch, setTouch] = useState(false);
  const [clicks, setClicks] = useState(0);
  const [touched, setTouched] = useState(false);
  const shown = useRef<string[]>([]);
  const listed = new Set<string>();
  for (const i of live ?? []) {
    listed.add(noticeKey(i));
    store.set(noticeKey(i), i);
  }
  const gone = new Set(live === null ? [] : [...store.keys()].filter((k) => !listed.has(k)));
  const waiting = [...gone].join("\n");
  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(
      () => {
        for (const k of waiting.split("\n")) store.delete(k);
        drop((n) => n + 1);
      },
      over || touch ? PAUSE_MS : AWAY_MS,
    );
    return () => clearTimeout(t);
  }, [waiting, over, touch, clicks, store]);
  useEffect(() => {
    if (!touched) return;
    const t = setTimeout(() => setTouched(false), PAUSE_MS);
    return () => clearTimeout(t);
  }, [touched, clicks]);
  let rows = [...store.values()].sort(order);
  if (over || touched) {
    const at = new Map(shown.current.map((k, n) => [k, n]));
    rows = rows.sort((a, b) => (at.get(noticeKey(a)) ?? at.size) - (at.get(noticeKey(b)) ?? at.size));
  }
  shown.current = rows.map(noticeKey);
  return {
    rows,
    gone,
    props: {
      onPointerEnter: (e: PointerEvent) => setOver(e.pointerType === "mouse"),
      onPointerLeave: () => setOver(false),
      onPointerDown: (e: PointerEvent) => {
        const finger = e.pointerType === "touch" || e.pointerType === "pen";
        setTouch(finger);
        setTouched(finger);
        setClicks((n) => n + 1);
      },
      onClick: () => setClicks((n) => n + 1),
    },
  };
}
