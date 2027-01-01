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

const TABBABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

const inForm = (t: EventTarget | null): boolean => (t as Element | null)?.closest?.("form") != null;

/** Hover and focus open it, a click keeps it; while compacting or editing the size only Escape or the button closes it. */
export function useDetailsOpen(compacting: boolean) {
  const [open, setOpen] = useState(false);
  const pinned = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const quiet = useRef(false);
  const passed = useRef(false);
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
      if (pinned.current) return;
      if (held()) leave();
      else close();
    }, LEAVE_MS);
  };
  const focusMoved = (to: EventTarget | null) => {
    const node = to as Node;
    if (!open || panel.current?.contains(node) || button.current?.contains(node)) return;
    if (!held()) close();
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
      onPointerCancel: () => void (quiet.current = false),
      onPointerEnter: hover(show),
      onPointerLeave: (e: PointerEvent) => {
        quiet.current = false;
        hover(leave)(e);
      },
      onFocus: () => {
        if (!quiet.current) show();
      },
      onBlur: (e: FocusEvent) => {
        passed.current = false;
        if (e.relatedTarget) focusMoved(e.relatedTarget);
        else if (open) leave();
      },
      onKeyDown: (e: KeyboardEvent) => {
        if (e.key !== "Tab" || e.shiftKey || !open) return;
        if (passed.current) return void (passed.current = false);
        e.preventDefault();
        panel.current?.focus();
      },
    },
    panel: {
      ref: panel,
      onPointerEnter: hover(stay),
      onPointerLeave: hover(leave),
      onBlur: (e: FocusEvent) => {
        if (e.relatedTarget) focusMoved(e.relatedTarget);
      },
      onKeyDownCapture: (e: KeyboardEvent) => {
        if (e.key !== "Tab") return;
        const stops = [...(panel.current?.querySelectorAll<HTMLElement>(TABBABLE) ?? [])];
        const at = document.activeElement;
        const edge = e.shiftKey ? at === panel.current || at === stops[0] : at === (stops.at(-1) ?? panel.current);
        if (!edge) return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.shiftKey && !held()) return close();
        passed.current = !e.shiftKey;
        quiet.current = true;
        button.current?.focus();
        quiet.current = false;
      },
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
