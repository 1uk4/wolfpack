"use client";
import type { ReactNode } from "react";
import { useFrameThreadApi } from "../../../shared/shell/frame-data";
import { SubagentModalProvider } from "./subagent-modal";

/** The shell-level host: one subagent modal for every page (chat, bar, delivery cards, sidebar rows). It always wraps the same way, so the shell never remounts when the thread api arrives (it is read from prefs, async); the modal waits for it. */
export function SubagentHost({ children }: { children: ReactNode }): ReactNode {
  const api = useFrameThreadApi();
  return <SubagentModalProvider api={api}>{children}</SubagentModalProvider>;
}
