import type { ActivityHistoryRowWire } from "@wolfpack/protocol";

export type HistoryRow = ActivityHistoryRowWire;

export interface HistoryState {
	status: "loading" | "ready" | "error";
	rows: readonly HistoryRow[];
	nextCursor?: string;
	message?: string;
	/** A "Load more" fetch is in flight (the rows stay shown). */
	loadingMore: boolean;
}

export type HistoryAction =
	| { type: "load" }
	| { type: "loaded"; rows: readonly HistoryRow[]; nextCursor?: string }
	| { type: "more" }
	| { type: "appended"; rows: readonly HistoryRow[]; nextCursor?: string }
	| { type: "empty" }
	| { type: "failed"; message: string };

export const initialHistory: HistoryState = { status: "loading", rows: [], loadingMore: false };

export function reduceHistory(s: HistoryState, a: HistoryAction): HistoryState {
	switch (a.type) {
		case "load":
			return initialHistory;
		case "loaded":
			return { status: "ready", rows: a.rows, nextCursor: a.nextCursor, loadingMore: false };
		case "more":
			return { ...s, loadingMore: true };
		case "appended":
			return { status: "ready", rows: [...s.rows, ...a.rows], nextCursor: a.nextCursor, loadingMore: false };
		case "empty":
			return { status: "ready", rows: [], loadingMore: false };
		case "failed":
			return { ...s, status: "error", message: a.message, loadingMore: false };
	}
}
