"use client";
import { createContext, useContext, type ReactNode } from "react";
import type { SystemId, SystemManifest } from "../manifest";

interface SystemsValue {
  systems: readonly SystemManifest[];
  /** Systems switched off on this device (the `console.hidden-systems` pref). Required systems stay on whatever it says. */
  hidden: readonly SystemId[];
}

const SystemsContext = createContext<SystemsValue>({ systems: [], hidden: [] });

/** Gives views the manifests and the device's hidden set. The app wraps the shell in it; a test mounts a view inside it. */
export function SystemsProvider({ systems, hidden, children }: SystemsValue & { children: ReactNode }): ReactNode {
  return <SystemsContext.Provider value={{ systems, hidden }}>{children}</SystemsContext.Provider>;
}

export function useSystems(): SystemsValue {
  return useContext(SystemsContext);
}
