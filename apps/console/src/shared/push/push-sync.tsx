"use client";
import { Bell, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Bar } from "../app/connection-banner";
import { pushBrowser, pushDemoPrompt } from "../query/push-browser";
import { useFrameNeedsYou, useFramePushCalls } from "../shell/frame-data";
import { addressOf } from "../shell/needs-you-loop-open";
import { browserActiveEnv, startActiveBeat } from "./push-active";
import { useFront, usePushWatch } from "./push-watch";
import { forgetShown, readShown, reviewShown, type Shown } from "./push-shown";
import { goTo, useHashPath } from "../shell/route-seam";
import { useSystems } from "../shell/systems-context";

const OPEN_MESSAGE = "wolfpack.open-need";
// A tap whose item the hub never answers for must not take the owner somewhere later, or hold back the prompt.
const OPEN_WAIT_MS = 30_000;

const needOfHash = (): string | null => {
  const hash = window.location.hash;
  return hash.startsWith("#/?") ? new URLSearchParams(hash.slice(3)).get("need") : null;
};

// iOS may not return a notification's tag, so the key travels in its data too.
const keyOf = (n: Notification): string => (n.data as { key?: string } | null)?.key ?? n.tag;

interface Ask {
  after: string;
}

export function PushSync(): ReactNode {
  const calls = useFramePushCalls();
  const { hasPush } = usePushWatch();

  useEffect(() => (hasPush ? startActiveBeat(browserActiveEnv(), calls.active) : undefined), [calls, hasPush]);

  const { load, updatedAt, reload } = useFrameNeedsYou();
  const data = load.status === "ready" ? load.data : null;
  const fromHub = load.status === "ready" && load.asOf === null ? updatedAt : null;
  const { systems, hidden } = useSystems();
  useHashPath();

  const ask = useCallback((): Ask => {
    const after = new Date().toISOString();
    void reload();
    return { after };
  }, [reload]);

  const [opening, setOpening] = useState<(Ask & { key: string }) | null>(() => {
    const key = needOfHash();
    return key ? { key, after: new Date().toISOString() } : null;
  });
  // A cold start may show the device's saved list, which cannot answer for a new item.
  const [coldStart] = useState(opening !== null);
  useEffect(() => {
    if (coldStart) void reload();
  }, [coldStart, reload]);
  const pending = useRef(opening);
  pending.current = opening;
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (fromHub !== null && !data?.items.some((i) => i.key === opened.current)) opened.current = null;
  }, [data, fromHub]);
  useEffect(() => {
    if (!opening) return;
    const drop = () => setOpening(null);
    const moved = () => {
      if (needOfHash() !== opening.key) drop();
    };
    const timer = setTimeout(drop, OPEN_WAIT_MS);
    window.addEventListener("hashchange", moved);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("hashchange", moved);
    };
  }, [opening]);
  useEffect(() => {
    const sw = typeof navigator === "undefined" ? undefined : navigator.serviceWorker;
    const heard = (e: MessageEvent) => {
      const d = e.data as { type?: string; key?: string } | null;
      if (d?.type === OPEN_MESSAGE && d.key) setOpening({ key: d.key, ...ask() });
    };
    sw?.addEventListener("message", heard);
    sw?.startMessages?.();
    return () => sw?.removeEventListener("message", heard);
  }, [ask]);
  useEffect(() => {
    if (!opening) return;
    const item = data?.items.find((i) => i.key === opening.key);
    if (!item && !(fromHub !== null && fromHub >= opening.after)) return;
    setOpening(null);
    opened.current = opening.key;
    setOffer((o) => (o?.tag === opening.key ? null : o));
    void forgetShown([opening.key]).catch(() => {});
    // Replaced, so Back never returns to ?need=.
    if (needOfHash() !== null) window.history.replaceState(null, "", "#/");
    const href = item ? addressOf(item, systems, hidden) : null;
    goTo(href ?? "#/");
  }, [opening, data, fromHub, systems, hidden]);

  const [check, setCheck] = useState<Ask | null>(null);
  const [offer, setOffer] = useState<Shown | null>(null);
  const installed = useMemo(() => pushBrowser().installed, []);
  const front = useCallback(() => setCheck(ask()), [ask]);
  useFront(front, { on: installed && hasPush, atStart: true });
  useEffect(() => {
    if (!check || !data || fromHub === null || fromHub < check.after || opening) return;
    setCheck(null);
    void (async () => {
      const notes = (await (await navigator.serviceWorker.getRegistration())?.getNotifications()) ?? [];
      const r = reviewShown({ shown: await readShown(), onScreen: notes.map(keyOf), items: data.items, stale: data.stale });
      for (const n of notes) if (r.answered.includes(keyOf(n))) n.close();
      await forgetShown(r.answered);
      // A tap may have been reported while the record was read.
      setOffer(r.missed.filter((s) => s.tag !== pending.current?.key && s.tag !== opened.current).at(-1) ?? null);
    })().catch(() => {});
  }, [check, data, fromHub, opening]);

  const [demo, setDemo] = useState(pushDemoPrompt);
  const waiting = offer && (!data || data.items.some((i) => i.key === offer.tag)) ? offer : null;
  const body = demo ?? waiting?.body;
  if (body === undefined) return null;
  const dismiss = () => {
    setDemo(null);
    if (!waiting) return;
    setOffer(null);
    void forgetShown([waiting.tag]).catch(() => {});
  };
  const open = () => (waiting ? setOpening({ key: waiting.tag, ...ask() }) : dismiss());
  return (
    <Bar tone="notice">
      <div className="flex min-h-11 items-center gap-2 text-sm">
        <Bell aria-hidden="true" className="size-4 shrink-0" />
        <span className="line-clamp-2 min-w-0 [overflow-wrap:anywhere]">A wolf is waiting: {body}</span>
        <button type="button" onClick={open} className="ml-auto inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center px-2 font-medium underline">
          Open
        </button>
        <button
          type="button"
          aria-label="Dismiss"
          onClick={dismiss}
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-md hover:bg-accent"
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      </div>
    </Bar>
  );
}
