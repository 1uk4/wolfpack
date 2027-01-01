"use client";
// A click on any desktop notification (no UI): main focused the window and sends the "/#/..." address back; open it. Mounted once in shell.tsx, so there is one listener for every notifier.
import { useEffect } from "react";
import type { ReactNode } from "react";
import { desktopBridge } from "./electron-chrome";

export function DesktopNoticeClicks(): ReactNode {
  useEffect(
    () =>
      desktopBridge()?.onNavigate?.((href) => {
        if (href.startsWith("/#/")) window.location.hash = href.slice(1);
      }),
    [],
  );
  return null;
}
