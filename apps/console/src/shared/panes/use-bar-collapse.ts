"use client";
import { useEffect, useRef } from "react";
import type { AttachedThreadApi } from "../chat-bar/attached-thread";

/** Collapses the bar to its icon off the attached thread's page and restores the docked bar on return; on a phone, on every such page, without saving it. */
export function useBarCollapse({
  api,
  phone,
  page,
  onOwnPage,
  swapping,
}: {
  api: AttachedThreadApi | null;
  phone: boolean;
  page: string;
  onOwnPage: boolean;
  swapping: boolean;
}): void {
  const prevOnPage = useRef(onOwnPage);
  const seenPage = useRef<string | null>(null);
  const autoCollapsed = useRef(false);
  const wasPhone = useRef(phone);
  const settled = !!api?.ready && api.loadState !== "loading";
  const attached = !!api?.attached;
  useEffect(() => {
    const was = prevOnPage.current;
    prevOnPage.current = onOwnPage;
    const widened = wasPhone.current && !phone;
    wasPhone.current = phone;
    if (widened) seenPage.current = null;
    if (!api) return;
    if (phone) {
      if (!settled) return;
      const arrived = seenPage.current !== page;
      seenPage.current = page;
      if (attached && onOwnPage) api.setMinimized(false, false);
      else if (arrived && !swapping) api.setMinimized(true, false);
    } else if (widened) api.restoreMinimized();
    else if (attached && was && !onOwnPage && !swapping) {
      if (!api.minimized) {
        autoCollapsed.current = true;
        api.setMinimized(true);
      }
    } else if (attached && !was && onOwnPage && autoCollapsed.current) {
      autoCollapsed.current = false;
      api.setMinimized(false);
    }
  }, [page, onOwnPage, settled, phone]); // oxlint-disable-line react-hooks/exhaustive-deps -- reacts to the page change only
}
