/** Parallel threads in one folder workspace (ADR 0119 §5): allowed, never serialised, but each side is warned. */
export interface ThreadAt {
  id: string;
  cwd: string;
  busy: boolean;
}

/** Ids of other threads mid-turn in `cwd`. */
export function activeThreadsByCwd(threads: ThreadAt[], self: string, cwd: string): string[] {
  return threads.filter((t) => t.id !== self && t.busy && t.cwd === cwd).map((t) => t.id);
}

/** The one-line notice prepended to the starting turn's context; "" when alone. */
export function parallelFolderNotice(others: string[]): string {
  return others.length ? `Another thread (${others.join(", ")}) is working in this folder.\n` : "";
}
