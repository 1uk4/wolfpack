/**
 * The KB graph types the ported graph modules read, and the two entry links they build.
 * Copied from src/core/kb/kb.ts (types re-exported from @wolfpack/client, entryHref, workHref); nothing else of that file is needed here.
 */
export type { KbGraph, KbGraphNode, KbNodeKind, WorkRecordResponse } from "@wolfpack/protocol";

export const entryHref = (id: string): string => `/kb/entry/${encodeURIComponent(id)}`;
export const workHref = (id: string): string => `/kb/work/${encodeURIComponent(id)}`;
