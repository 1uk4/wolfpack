"use client";
/**
 * The subagent-modal opener (context + hook), kept apart from the modal so the floating bar can open a subagent
 * without importing the chat session module. the thread system's SubagentHost supplies it at the shell. It lives in shared/ so the sidebar can use it.
 */
import { createContext, useContext } from "react";
import type { SubagentSummary } from "@wolfpack/protocol";

export interface SubagentOpener {
  /** Open the subagent modal over the current page for this child. */
  openSubagent: (child: SubagentSummary) => void;
  closeSubagent: () => void;
}
export const OpenerContext = createContext<SubagentOpener | null>(null);
const NOOP: SubagentOpener = { openSubagent: () => {}, closeSubagent: () => {} };

/** Outside a provider the opener does nothing. */
export const useSubagentModal = (): SubagentOpener => useContext(OpenerContext) ?? NOOP;
