"use client";
// OS notification when a wolf answers: a thread that was working and is now idle, while the owner is away from it (the tab is hidden, or
// another thread is open). Needs permission already granted (the sidebar's "Notify me"). A thread that stops to ask the owner something is
// the needs-you notifier, not this one. The text is the old notifier's: "<wolf> · <thread title>" over the first line of the
// wolf's final message, read from the thread's last page.
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import type { AnyThreadSummary } from "@wolfpack/protocol";
import { linkFromFocused, useLayout } from "../panes/pane-context";
import { useFrameThreadApi, useFrameThreads } from "./frame-data";
import { desktopBridge } from "./electron-chrome";
import { claimOnce, finishedReplies, replyBody } from "./reply-notices";
import type { ReplyNotice, TabLocks } from "./reply-notices";

export function ReplyNotifier(): ReactNode {
  const { load } = useFrameThreads();
  const { layout } = useLayout();
  const focused = layout.panes[layout.focus]?.route ?? "/";
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  const last = useRef<AnyThreadSummary[] | null>(null);
  const data = load.status === "ready" && load.asOf === null ? load.data : null;
  const threadApi = useFrameThreadApi();
  const apiRef = useRef(threadApi);
  apiRef.current = threadApi;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // As the old notifier did when a turn ended: read the thread's last page and announce the wolf's final message. A page that still ends on
  // the owner's prompt has not caught up yet: look again, three times, 1.5 s apart.
  const judge = async (n: ReplyNotice, attempt: number): Promise<void> => {
    try {
      const detail = await apiRef.current?.getThread(n.id, { limit: 20 });
      if (!alive.current) return;
      const final = detail?.messages[detail.messages.length - 1];
      if (!detail || !final || final.role === "user") {
        if (attempt < 3) setTimeout(() => void judge(n, attempt + 1), 1500);
        return;
      }
      const body = replyBody(final.text);
      if (body === "") return; // a tool-only turn ends on a message without text: nothing to say
      const route = `/threads?id=${encodeURIComponent(n.id)}`;
      if (document.visibilityState === "visible" && focusedRef.current === route) return;
      const title = `${n.wolf} \u00b7 ${detail.title || n.title}`;
      const key = `reply:${n.id}:${final.id}`;
      const bridge = desktopBridge();
      if (bridge?.notify) {
        bridge.notify({ key, title, body, href: `#${route}`, always: true });
        return;
      }
      const deliver = () => {
        const note = new Notification(title, { body, tag: key });
        note.onclick = () => {
          window.focus();
          if (!linkFromFocused(route)) window.location.hash = `#${route}`;
        };
      };
      void claimOnce(typeof navigator === "undefined" ? undefined : (navigator.locks as TabLocks | undefined), key, deliver);
    } catch {
      /* a missed reply notification is not worth surfacing */
    }
  };
  useEffect(() => {
    if (!data) return;
    const notices = finishedReplies(last.current, data);
    last.current = data;
    // The desktop shell shows the OS notification itself (one window, no tab claim); a browser needs the granted permission.
    if (!desktopBridge()?.notify && (typeof Notification === "undefined" || Notification.permission !== "granted")) return;
    for (const n of notices) void judge(n, 0);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- judge reads refs only
  }, [data]);
  // A click on the desktop notification: main focused the window and sends the href back; open it like a click on the thread.
  useEffect(
    () =>
      desktopBridge()?.onNavigate?.((href) => {
        if (href.startsWith("#/")) window.location.hash = href;
      }),
    [],
  );
  return null;
}
