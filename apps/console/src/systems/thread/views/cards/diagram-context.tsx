"use client";
// Which diagram, if any, the thread page has open full-screen. The page wraps itself in the provider; a diagram in the transcript
// asks to open through `useOpenDiagram` (null outside a page, so previews show no expand icon) and the overlay mount reads the state.
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

interface DiagramState {
  source: string | null;
  open(source: string): void;
  close(): void;
}

const DiagramContext = createContext<DiagramState | null>(null);

export function DiagramProvider({ children }: { children: ReactNode }): ReactNode {
  const [source, setSource] = useState<string | null>(null);
  const close = useCallback(() => setSource(null), []);
  const value = useMemo<DiagramState>(() => ({ source, open: setSource, close }), [source, close]);
  return <DiagramContext.Provider value={value}>{children}</DiagramContext.Provider>;
}

/** Open a diagram full-screen, or null when no page provides one. */
export function useOpenDiagram(): ((source: string) => void) | null {
  return useContext(DiagramContext)?.open ?? null;
}

/** The open diagram's source and how to close it. */
export function useOpenDiagramState(): { source: string | null; close(): void } {
  const ctx = useContext(DiagramContext);
  return { source: ctx?.source ?? null, close: ctx?.close ?? (() => undefined) };
}
