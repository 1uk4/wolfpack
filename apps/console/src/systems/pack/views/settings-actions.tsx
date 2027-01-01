"use client";
import { useCallback, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function SettingsActions({ embedded, children }: { embedded: boolean; children: ReactNode }): ReactNode {
  const [slot, setSlot] = useState<Element | null>(null);
  const anchor = useCallback((node: Element | null) => {
    if (node) setSlot(node.closest("[data-settings-page]")?.querySelector('[data-slot="settings-actions"]') ?? null);
  }, []);
  const inline = (
    <div ref={embedded ? anchor : undefined} className="flex flex-wrap items-center gap-2">
      {children}
    </div>
  );
  if (!embedded || !slot) return inline;
  return (
    <>
      <span ref={anchor} hidden />
      {createPortal(children, slot)}
    </>
  );
}
