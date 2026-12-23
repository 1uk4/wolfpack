"use client";
import { createContext, createElement, useContext, useEffect, useRef, type ReactNode } from "react";
import type { EventHub, HubFrameEvent } from "./hub";

const HubContext = createContext<EventHub | null>(null);

export function EventHubProvider({ hub, children }: { hub: EventHub; children: ReactNode }): ReactNode {
  return createElement(HubContext.Provider, { value: hub }, children);
}

/** Subscribes the component to a topic while mounted. `onResync` runs when the hub lost the cursor: re-read what this view shows. */
export function useTopic(topic: string | null, handler: (event: HubFrameEvent) => void, onResync?: () => void): void {
  const hub = useContext(HubContext);
  const h = useRef(handler);
  const r = useRef(onResync);
  h.current = handler;
  r.current = onResync;
  useEffect(() => {
    if (!hub || topic === null) return;
    return hub.subscribe(topic, (e) => h.current(e), { onResync: () => r.current?.() });
  }, [hub, topic]);
}
