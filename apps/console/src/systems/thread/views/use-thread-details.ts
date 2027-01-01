"use client";
import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent } from "react";
import type { ThreadContext } from "@wolfpack/protocol";

const LEAVE_MS = 160;

export function useCompaction(onCompact: (() => Promise<unknown>) | undefined, context: ThreadContext | null) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    if (!onCompact) return;
    setBusy(true);
    setError(null);
    try {
      await onCompact();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Compaction failed");
    } finally {
      setBusy(false);
    }
  };
  return {
    run,
    running: busy || context?.compacting === true,
    failure: error ?? (context?.compactError ? `Compaction failed: ${context.compactError}` : null),
  };
}

const inForm = (t: EventTarget | null): boolean => (t as Element | null)?.closest?.("form") != null;

/** Hover and focus open it, a click keeps it; while compacting or editing the size only Escape or the button closes it. */
export function useDetailsOpen(compacting: boolean) {
  const [open, setOpen] = useState(false);
  const pinned = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const quiet = useRef(false);
  const running = useRef(compacting);
  running.current = compacting;
  const held = () => running.current || panel.current?.querySelector("form") != null;
  const stay = () => clearTimeout(timer.current);
  useEffect(() => stay, []);

  const show = () => {
    stay();
    setOpen(true);
  };
  const close = () => {
    stay();
    const within = panel.current?.contains(document.activeElement) === true;
    pinned.current = false;
    setOpen(false);
    if (!within) return;
    quiet.current = true;
    button.current?.focus();
    quiet.current = false;
  };
  const leave = () => {
    stay();
    timer.current = setTimeout(() => {
      if (!pinned.current && !held()) close();
    }, LEAVE_MS);
  };
  const hover = (on: () => void) => (e: PointerEvent) => {
    if (e.pointerType !== "touch") on();
  };
  return {
    open,
    close,
    button: {
      ref: button,
      onClick: () => {
        quiet.current = false;
        if (pinned.current) return close();
        pinned.current = true;
        show();
      },
      onPointerDown: () => void (quiet.current = true),
      onPointerUp: () => void (quiet.current = false),
      onPointerEnter: hover(show),
      onPointerLeave: hover(leave),
      onFocus: () => {
        if (!quiet.current) show();
      },
      onBlur: (e: FocusEvent) => {
        if (open && !panel.current?.contains(e.relatedTarget as Node | null)) leave();
      },
      onKeyDown: (e: KeyboardEvent) => {
        if (e.key !== "Tab" || e.shiftKey || !open) return;
        e.preventDefault();
        panel.current?.focus();
      },
    },
    panel: {
      ref: panel,
      onPointerEnter: hover(stay),
      onPointerLeave: hover(leave),
      onFocus: stay,
      onOpenAutoFocus: (e: Event) => e.preventDefault(),
      onCloseAutoFocus: (e: Event) => e.preventDefault(),
      onFocusOutside: (e: Event) => e.preventDefault(),
      onPointerDownOutside: (e: { target: EventTarget | null; preventDefault: () => void }) => {
        if (held() || button.current?.contains(e.target as Node)) e.preventDefault();
      },
      keepEscape: inForm,
    },
  };
}
