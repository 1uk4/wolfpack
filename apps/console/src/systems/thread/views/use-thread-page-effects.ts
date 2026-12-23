"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toggleAllReasoning } from "../../../shared/ui/reasoning";
import { recordFrame } from "../../../shared/chat-bar/frame-badges";
import { setPagePendingAsk } from "../../../shared/chat-bar/page-pending";
import { parseFrameDescriptor } from "../../../shared/viewer/view-descriptor";
import { threadHost } from "../../../shared/viewer/viewer-host";
import { openView, refreshView } from "../../../shared/viewer/viewer-store";
import { shouldOpenOnArrival, viewArrivals } from "../model/view-arrivals";
import { pin, pinView, syncFramePins, syncObjectPins, unpin, unpinView } from "../model/pin-store";
import { applyAgentTaskPin, lastAgentTaskPin } from "../model/pin-persist";
import type { objectBlocks } from "../model/pins";

const hasFiles = (e: DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes("Files");

/**
 * Image files dropped anywhere on the page go to the composer. While the page is open, a file drag is always taken (dragover
 * cancelled), so a miss never makes the browser navigate to the file. Returns whether a file is being dragged over the page.
 * A page that is not `active` (kept hidden) listens to nothing.
 */
export function usePageDrop(onFiles: (files: File[]) => void, active = true): boolean {
  const [over, setOver] = useState(false);
  const sink = useRef(onFiles);
  sink.current = onFiles;
  useEffect(() => {
    if (!active) return;
    let depth = 0;
    const enter = (e: DragEvent) => {
      if (hasFiles(e) && depth++ === 0) setOver(true);
    };
    const leave = (e: DragEvent) => {
      if (hasFiles(e) && --depth <= 0) {
        depth = 0;
        setOver(false);
      }
    };
    const overFn = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    // Capture phase: runs before any handler can stop the event (the bar's drop does), and no dragleave follows a drop.
    const reset = () => {
      depth = 0;
      setOver(false);
    };
    const leftWindow = (e: DragEvent) => {
      if (e.relatedTarget === null) reset();
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      // A handler below (the bar's drop) already took these files: one drop, one owner.
      const taken = e.defaultPrevented;
      e.preventDefault();
      if (!taken) sink.current(Array.from(e.dataTransfer?.files ?? []));
    };
    document.addEventListener("dragenter", enter);
    document.addEventListener("dragleave", leave);
    document.addEventListener("dragover", overFn);
    document.addEventListener("drop", drop);
    document.addEventListener("drop", reset, true);
    document.addEventListener("dragend", reset, true);
    document.addEventListener("dragleave", leftWindow, true);
    return () => {
      document.removeEventListener("drop", reset, true);
      document.removeEventListener("dragend", reset, true);
      document.removeEventListener("dragleave", leftWindow, true);
      document.removeEventListener("dragenter", enter);
      document.removeEventListener("dragleave", leave);
      document.removeEventListener("dragover", overFn);
      document.removeEventListener("drop", drop);
      setOver(false);
    };
  }, [active]);
  return over;
}

export interface PageEffectsInput {
  id: string;
  /** False while the page is kept hidden: no tint, key handler, pins, viewer opens or badge. They run again when it shows. */
  active: boolean;
  canvasBg: string;
  blocks: ReturnType<typeof objectBlocks>;
  messages: readonly unknown[];
  status: string;
  /** Catch-up window after a reveal, in ms. Default CATCH_UP_MS; tests shorten it. */
  catchUpMs?: number;
  /** How many times the host has re-shown this page (0 on first open). A change while shown arms the catch-up window. */
  revealSeq?: number;
  wolf: string;
  boundTask: string | undefined;
  taskHidden: boolean;
  pagedPending: boolean;
  onTaskPinApplied: () => void;
}

/** How long after a reveal arrivals count as catch-up. A catch-up slower than this (slow link) can still open the viewer. */
const CATCH_UP_MS = 3000;

/** The page's effects on the rest of the console (document, pin store, viewer, bar badge), all gated on `active`. */
export function useThreadPageEffects({
  id,
  active,
  canvasBg,
  blocks,
  messages,
  status,
  wolf,
  boundTask,
  taskHidden,
  pagedPending,
  onTaskPinApplied,
  catchUpMs = CATCH_UP_MS,
  revealSeq = 0,
}: PageEffectsInput): void {
  // The canvas tint must reach the document (it paints behind the page), so it goes on <html> and is removed when the page goes or hides.
  useLayoutEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    root.style.setProperty("--wp-canvas-bg", canvasBg);
    return () => {
      root.style.removeProperty("--wp-canvas-bg");
    };
  }, [active, canvasBg]);

  const onApplied = useRef(onTaskPinApplied);
  onApplied.current = onTaskPinApplied;
  useEffect(() => {
    if (!active) return;
    applyAgentTaskPin(id, boundTask, lastAgentTaskPin(messages as never));
    onApplied.current();
  }, [active, id, boundTask, messages]);

  // The transcript's checklist / decision / graph objects feed the pin store (newest of each type auto-pins; the agent's pinned:false removes; an owner dismissal holds).
  useEffect(() => {
    if (!active) return;
    syncObjectPins(
      id,
      blocks
        .filter((o) => o.type !== "view")
        .map((o) => ({
          type: o.type,
          id: o.objectId,
          rev: o.rev,
          pinRev: o.pinRev,
          ...(o.pinned !== undefined ? { pinned: o.pinned } : {}),
          ...(o.data && typeof (o.data as { title?: unknown }).title === "string" ? { title: (o.data as { title: string }).title } : {}),
        })),
    );
  }, [active, id, blocks]);

  // The agent's pin on show_view objects (work, kb, frame): pinned false removes the chip, true adds it. Only while streaming, so a reload never overrides the owner's own pin state; each objectId:rev once.
  const viewsApplied = useRef(new Set<string>());
  useEffect(() => {
    if (!active || (status !== "streaming" && status !== "submitted")) return;
    for (const o of blocks) {
      if (o.type !== "view" || o.pinned === undefined) continue;
      const k = `${o.objectId}:${o.rev}`;
      if (viewsApplied.current.has(k)) continue;
      viewsApplied.current.add(k);
      if (o.pinned) pinView(id, { kind: o.data.kind, id: o.data.id, ...(o.data.title ? { title: o.data.title } : {}) });
      else unpinView(id, { kind: o.data.kind, id: o.data.id });
    }
  }, [active, id, blocks, status]);

  // Every frame the wolf showed (history too) becomes a badge in the bar; recording needs no frame read (TH-20.6).
  useEffect(() => {
    if (!active || !wolf) return;
    const pins: { id: string; rev: number; title?: string }[] = [];
    for (const b of blocks) {
      if (b.type !== "view") continue;
      const f = parseFrameDescriptor({ ...(b.data as object), rev: b.rev }, wolf);
      if (!f) continue;
      recordFrame(id, { objectId: b.objectId, path: f.id, title: f.title, rev: f.rev });
      pins.push({ id: f.id, rev: b.rev, ...(f.title ? { title: f.title } : {}) });
    }
    syncFramePins(id, pins); // the pin store decides: pins once, an owner's unpin holds until a newer rev
  }, [active, id, blocks, wolf]);

  // show_view arrivals (TH-20.8): a view that streams in while this thread is on screen opens the viewer on a wide window; history replay never does.
  // A hidden page has no effects and no session lease (Activity), so what the thread did meanwhile reaches it as catch-up right after the reveal.
  // Blocks carry no timestamp, so the catch-up is a bounded window after a reveal (not after the first visit): arrivals in it are marked seen
  // without opening. It ends after CATCH_UP_MS; it never depends on the connection flapping. Trade-off: a view the wolf shows within CATCH_UP_MS of the reveal (during reveal -> reconnect) counts as
  // catch-up and does not open. The kept views live only under #/threads (Work/KB and back drops them; intended for now).
  const arrivalsSeen = useRef(new Set<string>());
  const arrivalsPrimed = useRef(false);
  const catchingUp = useRef(false);
  // A reveal (revealSeq going up while shown) opens the catch-up window. The host counts reveals, so a first mount (0) never arms one.
  useEffect(() => {
    if (!active || revealSeq === 0) return;
    catchingUp.current = true;
    const t = setTimeout(() => {
      catchingUp.current = false;
    }, catchUpMs);
    return () => {
      catchingUp.current = false;
      clearTimeout(t);
    };
  }, [active, revealSeq, catchUpMs]);
  useEffect(() => {
    const silent = catchingUp.current;
    if (!wolf) return;
    const live = active && !silent && arrivalsPrimed.current && (status === "streaming" || status === "submitted");
    arrivalsPrimed.current = true;
    for (const d of viewArrivals(blocks, arrivalsSeen.current, live, wolf, threadHost(wolf, id))) {
      if (d.kind === "frame") refreshView(wolf, id, d);
      const onScreen = typeof document === "undefined" || document.visibilityState !== "hidden";
      const viewportWide = typeof window !== "undefined" && window.innerWidth >= 768;
      if (shouldOpenOnArrival({ isNew: true, onScreen, viewportWide })) openView(wolf, id, d);
    }
  }, [active, id, blocks, status, wolf]);

  // The bound item pins the task chip; the owner's x hides it for that item without unbinding.
  useEffect(() => {
    if (!active) return;
    if (boundTask && !taskHidden) pin(id, { kind: "task", id: "task", title: boundTask, pinnedBy: "agent" });
    else unpin(id, { kind: "task", id: "task" });
  }, [active, id, boundTask, taskHidden]);

  // ⌘T / Ctrl+T opens or closes every reasoning block, while this page is on screen.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "t") {
        e.preventDefault();
        toggleAllReasoning();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [active]);

  // TH-01.10: tell the bar's switcher a paged ask waits here before the list row says needs-you; withdrawn when it clears or the page closes or hides.
  useEffect(() => {
    if (!active || !wolf || !pagedPending) return;
    setPagePendingAsk(wolf, id, true);
    return () => setPagePendingAsk(wolf, id, false);
  }, [active, wolf, id, pagedPending]);
}
