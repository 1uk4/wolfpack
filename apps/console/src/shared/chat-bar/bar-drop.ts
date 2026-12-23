"use client";

/**
 * Image drops onto the floating chat. The bar's composer (chat-bar-composer.tsx) owns the attachments, so it registers where files go
 * (`registerBarDropSink`); the bar's outer box takes drag and drop through `useBarDrop`, and a docked bar also hands the thread page
 * its sink (`getDockedBarSink`) so a drop anywhere on the page attaches to the bar instead of the page's hidden composer.
 */
import { useEffect, useRef, useState, type DragEvent } from "react";

type Sink = (files: File[]) => void;
interface FileTransferLike {
  types?: ArrayLike<string>;
  files?: ArrayLike<File>;
}
/** Is a drag carrying files (so the composer should take the drop)? */
const dragHasFiles = (dt: FileTransferLike | null | undefined): boolean => Array.from(dt?.types ?? []).includes("Files");
/** The files of a drop, all of them: non-images get an error chip from the precheck instead of vanishing. */
const droppedFiles = (dt: FileTransferLike | null | undefined): File[] => Array.from(dt?.files ?? []);

let sink: { fn: Sink; docked: boolean } | null = null;

/** The composer says where dropped files go while it is mounted (null on unmount). `docked`: the bar is the thread page's composer. */
function registerBarDropSink(fn: Sink | null, docked = false): void {
  sink = fn ? { fn, docked } : null;
}

/** The bar's sink while the bar is docked in the thread page, else null (the page keeps its own composer). */
export const getDockedBarSink = (): Sink | null => (sink?.docked ? sink.fn : null);

/**
 * Drag and drop for the bar's box. `dropping` is true while a file is over the bar, and, for a docked bar, while a file is dragged
 * anywhere over the window (the page takes the drop there), so the bar shows where it will land.
 */
export function useBarDrop(docked: boolean) {
  const [over, setOver] = useState(false);
  const [pageDrag, setPageDrag] = useState(false);
  // Enter/leave depth counters: a child fires its own enter before the parent's leave, so over stays up until depth is back to 0 (Safari sends no relatedTarget).
  const barDepth = useRef(0);
  const pageDepth = useRef(0);
  useEffect(() => {
    if (!docked) return;
    const enter = (e: globalThis.DragEvent) => {
      if (!dragHasFiles(e.dataTransfer)) return;
      pageDepth.current += 1;
      setPageDrag(true);
    };
    const leave = () => {
      pageDepth.current = Math.max(0, pageDepth.current - 1);
      if (pageDepth.current === 0) setPageDrag(false);
    };
    const end = () => {
      pageDepth.current = 0;
      setPageDrag(false);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", end);
    window.addEventListener("dragend", end);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", end);
      window.removeEventListener("dragend", end);
      setPageDrag(false);
    };
  }, [docked]);
  const props = {
    onDragEnter: (e: DragEvent) => {
      if (sink && dragHasFiles(e.dataTransfer)) barDepth.current += 1;
    },
    onDragOver: (e: DragEvent) => {
      if (!sink || !dragHasFiles(e.dataTransfer)) return;
      e.preventDefault();
      setOver(true);
    },
    onDragLeave: () => {
      barDepth.current = Math.max(0, barDepth.current - 1);
      if (barDepth.current === 0) setOver(false);
    },
    onDrop: (e: DragEvent) => {
      barDepth.current = 0;
      pageDepth.current = 0;
      setOver(false);
      setPageDrag(false);
      if (!sink || !dragHasFiles(e.dataTransfer)) return;
      e.preventDefault();
      // The thread page also listens for drops on the document; without this the same files are attached twice.
      e.stopPropagation();
      sink.fn(droppedFiles(e.dataTransfer));
    },
  };
  return { dropping: over || pageDrag, props };
}

/** Registers the composer's file handler for the bar's drop target for as long as the composer is mounted. */
export function useRegisterBarDrop(fn: Sink, docked: boolean): void {
  useEffect(() => {
    registerBarDropSink(fn, docked);
    return () => registerBarDropSink(null);
  }, [fn, docked]);
}
