"use client";
import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function SettingsActions({ embedded, children }: { embedded: boolean; children: ReactNode }): ReactNode {
  const [slot, setSlot] = useState<Element | null>(null);
  useEffect(() => {
    if (embedded) setSlot(document.querySelector('[data-slot="settings-actions"]'));
  }, [embedded]);
  if (!embedded) return <div className="flex flex-wrap items-center gap-2">{children}</div>;
  return slot ? createPortal(children, slot) : <div className="flex flex-wrap items-center gap-2">{children}</div>;
}
