"use client";
// The panel host's toolbar slot: the element at the right end of the scope-chip row. A view mounted in a host portals its small controls
// (Activity's Filters button) into it; outside a host it is null and the view keeps its own layout.
import { createContext, useContext } from "react";

const ToolbarContext = createContext<HTMLElement | null>(null);
export const PanelToolbarProvider = ToolbarContext.Provider;
export const usePanelToolbar = (): HTMLElement | null => useContext(ToolbarContext);
