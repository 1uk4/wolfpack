"use client";
// TH-01.12: the full-page overlay the thread uses (sub-agent modal now, the task graph later). An opaque page with a header and a close
// button; it owns Esc (the one-Esc law: the innermost overlay closes first), traps Tab, puts focus back on the opener and locks the page scroll.
// In the Electron app the header pads clear of the macOS traffic lights and is a window-drag region (wp-lights-gutter, wp-drag).
import { useEffect, useId, useRef, type HTMLAttributes, type ReactNode } from "react";
import { X } from "lucide-react";
import { setBarHidden } from "../../../shared/chat-bar/bar-visibility";
import { pushEscLayer } from "../../../shared/ui/dismiss";
import { hitArea } from "../../../shared/ui/hit-area";
import { zClass } from "../../../shared/ui/z-layers";

const FOCUSABLE = 'button, a[href], textarea, input, select, summary, [tabindex="0"]';

/** Focusable and reachable: not disabled, and not hidden inside a closed <details> (its summary stays reachable). */
const reachable = (el: HTMLElement): boolean => {
  if ((el as HTMLButtonElement).disabled) return false;
  const d = el.closest("details");
  return !d || d.open || (el.tagName === "SUMMARY" && el.parentElement === d);
};

/** Open overlays. A child's effect runs before its parent's, so registration order is no guide to nesting: Esc closes the one that contains no other. */
const open = new Set<{ el: () => HTMLElement | null; close: () => void }>();
function closeInnermost(): void {
  const all = Array.from(open);
  const inner = [...all].reverse().find((a) => !all.some((b) => b !== a && a.el()?.contains(b.el() ?? null)));
  inner?.close();
}

/** The overlay's header band: clear of the traffic lights and a drag region in the desktop app; inert in a browser. */
export function OverlayHeader({ children, className = "", ...rest }: { children: ReactNode; className?: string } & HTMLAttributes<HTMLDivElement>): ReactNode {
  return (
    <div {...rest} className={`wp-drag wp-lights-gutter -ml-4 select-none ${className}`} data-overlay-header="">
      {children}
    </div>
  );
}

export function OverlayShell({
  label,
  labelledBy,
  testId,
  closeTestId,
  onClose,
  header,
  bleed = false,
  restoreFocus,
  children,
}: {
  /** aria-label, when there is no visible title element to point at. */
  label?: string;
  /** id of the visible title element (aria-labelledby). */
  labelledBy?: string;
  testId: string;
  closeTestId: string;
  onClose: () => void;
  /** The header row, given the close button. Omit when the body draws its own header (children as a function). */
  header?: (close: ReactNode) => ReactNode;
  /** Full-bleed: no page padding, so the body's own header spans the window edge to edge. */
  bleed?: boolean;
  /** Asked when the overlay unmounts: false skips putting focus back on the opener. */
  restoreFocus?: () => boolean;
  children: ReactNode | ((close: ReactNode) => ReactNode);
}): ReactNode {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef(restoreFocus);
  restoreFocusRef.current = restoreFocus;
  const closeRefFn = useRef(onClose);
  closeRefFn.current = onClose;
  // A full-window overlay covers the page the floating chat bar sits on: the bar stays out while it is open (one reason per instance).
  const barReason = `overlay:${useId()}`;
  useEffect(() => {
    setBarHidden(barReason, true);
    return () => setBarHidden(barReason, false);
  }, [barReason]);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    // The Esc stack: only the topmost layer hears Esc, so a stacked overlay closes innermost first.
    const entry = { el: () => dialogRef.current, close: () => closeRefFn.current() };
    open.add(entry);
    const pop = pushEscLayer(closeInnermost);
    return () => {
      open.delete(entry);
      pop();
      document.body.style.overflow = prevOverflow;
      if (opener?.isConnected && restoreFocusRef.current?.() !== false) opener.focus?.();
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const els = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []).filter(reachable);
      if (els.length === 0) return;
      const first = els[0]!;
      const last = els[els.length - 1]!;
      const active = document.activeElement;
      if (!dialogRef.current?.contains(active)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  const close = (
    <button
      ref={closeRef}
      type="button"
      aria-label="Close"
      data-testid={closeTestId}
      onClick={onClose}
      className={`ml-auto inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground ${hitArea}`}
    >
      <X className="size-5" aria-hidden="true" />
    </button>
  );
  return (
    <div
      ref={dialogRef}
      className={`fixed inset-0 ${zClass.modal} flex h-app max-h-app flex-col overflow-hidden bg-background${bleed ? "" : " px-4 pb-[max(1rem,var(--safe-bottom))] pt-[max(1rem,var(--safe-top))]"}`}
      role="dialog"
      aria-modal
      aria-label={labelledBy ? undefined : label}
      aria-labelledby={labelledBy}
      data-testid={testId}
    >
      {header?.(close)}
      {typeof children === "function" ? children(close) : children}
    </div>
  );
}
