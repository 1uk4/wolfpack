"use client";
import { RefreshCw, WifiOff } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { ConnectionState } from "./connection";

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleString([], { hour: "numeric", minute: "2-digit", month: "short", day: "numeric" });
}

const barsHeight = (without?: Element): number =>
  Math.round([...document.querySelectorAll("[data-bar]")].reduce((sum, b) => (b === without ? sum : sum + b.getBoundingClientRect().height), 0));

export function Bar({ children, tone = "warn" }: { children: ReactNode; tone?: "warn" | "notice" }): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const sync = () => root.style.setProperty("--banner-h", `${barsHeight()}px`);
    sync();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    // The border box: a bar's padding changes with its place among the bars.
    ro?.observe(el, { box: "border-box" });
    return () => {
      ro?.disconnect();
      root.style.setProperty("--banner-h", `${barsHeight(el)}px`);
    };
  }, []);
  return (
    <div
      ref={ref}
      role="status"
      data-bar=""
      style={{ paddingLeft: "max(0.75rem, var(--safe-left))", paddingRight: "max(0.75rem, var(--safe-right))" }}
      className={`sticky top-0 z-20 border-b pt-[var(--safe-top)] [[data-bar]~&]:pt-0 ${tone === "warn" ? "border-amber-500/40 bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-100" : "border-border bg-card text-foreground"}`}
    >
      {children}
    </div>
  );
}

/**
 * Connected (and still connecting) is a quiet dot; Reconnecting and Unreachable are a bar that pins to the top of the content.
 * Not paired is a neutral dot (no hub to be connected to); a refused offline token is a bar with a link to pair again.
 */
export function ConnectionBanner({
  state,
  paired = true,
  offlineRepair = false,
}: {
  state: ConnectionState;
  paired?: boolean;
  offlineRepair?: boolean;
}): ReactNode {
  if (!paired) {
    return (
      <div role="status" className="pointer-events-none absolute right-2 z-10 flex items-center" style={{ top: "max(0.5rem, var(--safe-top))" }}>
        <span aria-hidden="true" className="size-2 rounded-full bg-neutral-400" />
        <span className="sr-only">Not paired</span>
      </div>
    );
  }
  if (offlineRepair) {
    return (
      <Bar>
        <div className="flex min-h-11 items-center gap-2 text-sm">
          <WifiOff aria-hidden="true" className="size-4 shrink-0" />
          <span>Pair again to use offline.</span>
          <a href="#/pair" className="ml-auto inline-flex min-h-11 items-center px-2 font-medium underline">
            Pair again
          </a>
        </div>
      </Bar>
    );
  }
  if (state.status === "connected" || state.status === "connecting") {
    return (
      <div role="status" className="pointer-events-none absolute right-2 z-10 flex items-center" style={{ top: "max(0.5rem, var(--safe-top))" }}>
        <span aria-hidden="true" className={`size-2 rounded-full ${state.status === "connected" ? "bg-emerald-500" : "bg-neutral-400"}`} />
        <span className="sr-only">{state.status === "connected" ? "Connected" : "Connecting"}</span>
      </div>
    );
  }
  const unreachable = state.status === "unreachable";
  const Icon = unreachable ? WifiOff : RefreshCw;
  return (
    <Bar>
      <div className="flex min-h-11 items-center gap-2 text-sm">
        <Icon aria-hidden="true" className={`size-4 shrink-0 ${unreachable ? "" : "animate-spin"}`} />
        <span>
          {unreachable ? `Unreachable since ${formatTime(state.since)}.` : "Reconnecting to the hub."} Showing saved data; changes are off until the hub is
          back.
        </span>
      </div>
    </Bar>
  );
}

/** "As of <time>": put it on any view that shows a cached snapshot. */
export function AsOf({ asOf }: { asOf: string }): ReactNode {
  return <p className="text-xs text-neutral-500">As of {formatTime(asOf)} (saved copy, read-only)</p>;
}
