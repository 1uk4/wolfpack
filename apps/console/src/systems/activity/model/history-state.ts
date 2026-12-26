import type { ActivityHistoryRowWire } from "@wolfpack/protocol";

export type HistoryRow = ActivityHistoryRowWire;

export interface HistoryState {
  status: "loading" | "ready" | "error";
  rows: readonly HistoryRow[];
  nextCursor?: string;
  message?: string;
  /** A "Load more" fetch is in flight (the rows stay shown). */
  loadingMore: boolean;
  /** The last Load more failed: the rows stay and the list shows its own retry on the same cursor. */
  moreError?: string;
}

export type HistoryAction =
  | { type: "load" }
  | { type: "loaded"; rows: readonly HistoryRow[]; nextCursor?: string }
  | { type: "more" }
  | { type: "appended"; rows: readonly HistoryRow[]; nextCursor?: string }
  | { type: "empty" }
  /** Load more failed (not 401/403/404): rows and cursor stay, the list offers its own retry. */
  | { type: "more-failed"; message: string }
  /** Load more answered 403/404 (end of list) or 401 (the shell shows sign-in): stop loading; no error. */
  | { type: "more-end"; endOfList: boolean }
  | { type: "failed"; message: string };

export const initialHistory: HistoryState = { status: "loading", rows: [], loadingMore: false };

export function reduceHistory(s: HistoryState, a: HistoryAction): HistoryState {
  switch (a.type) {
    case "load":
      return initialHistory;
    case "loaded":
      return { status: "ready", rows: a.rows, nextCursor: a.nextCursor, loadingMore: false };
    case "more":
      return { ...s, loadingMore: true, moreError: undefined };
    case "more-failed":
      return { ...s, loadingMore: false, moreError: a.message };
    case "more-end":
      return { ...s, loadingMore: false, moreError: undefined, ...(a.endOfList ? { nextCursor: undefined } : {}) };
    case "appended":
      return { status: "ready", rows: [...s.rows, ...a.rows], nextCursor: a.nextCursor, loadingMore: false };
    case "empty":
      return { status: "ready", rows: [], loadingMore: false };
    case "failed":
      return { ...s, status: "error", message: a.message, loadingMore: false };
  }
}
