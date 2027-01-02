"use client";
import { useEffect, useRef } from "react";
import type { AttachedThreadApi } from "../chat-bar/attached-thread";

/** Collapses the bar to its icon off the attached thread's page and restores the docked bar on return; on a phone, on every such page. */
export function useBarCollapse({
  api,
  phone,
  page,
  onOwnPage,
  swapping,
}: {
  api: AttachedThreadApi | null;
  phone: boolean;
  /** The focused pane's page: its path, plus the thread when it shows one. */
  page: string;
  onOwnPage: boolean;
  swapping: boolean;
}): void {
  const prevOnPage = useRef(onOwnPage);
  const seenPage = useRef<string | null>(null);
  const autoCollapsed = useRef(false);
  const settled = !!api && api.loadState !== "loading";
  const attached = !!api?.attached;
  useEffect(() => {
    const was = prevOnPage.current;
    prevOnPage.current = onOwnPage;
    if (!api || !settled) return;
    const arrived = seenPage.current !== page;
    seenPage.current = page;
    if (phone) {
      if (attached && onOwnPage) api.setMinimized(false);
      else if (attached && arrived && !swapping) api.setMinimized(true);
    } else if (attached && was && !onOwnPage && !swapping) {
      if (!api.minimized) {
        autoCollapsed.current = true;
        api.setMinimized(true);
      }
    } else if (attached && !was && onOwnPage && autoCollapsed.current) {
      autoCollapsed.current = false;
      api.setMinimized(false);
    }
  }, [page, onOwnPage, settled]); // oxlint-disable-line react-hooks/exhaustive-deps -- reacts to the page change only
}
