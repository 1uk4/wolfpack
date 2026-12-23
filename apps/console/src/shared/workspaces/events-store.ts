/**
 * The live change-set store (no React): holds the sets by id, applies workspace events and refetches the minimum.
 *   change   → refetch that set only (skipped when the event's version is not newer than the held one)
 *   hello    → refetch only sets whose version differs from the held one
 *   resync   → refetch every set
 *   branches → bump `treeStamp` so the tree view refetches
 */
import type { WorkspaceEvent } from "@wolfpack/protocol";
import type { FileChange } from "./changes-model.ts";

export interface StoreSet {
  id: string;
  threadId: string;
  parentSetId?: string;
  root: string;
  files: FileChange[];
  workIds: string[];
  baseRef?: string;
  updatedAt: number;
  version: number;
}
export interface StoreState {
  sets: Record<string, StoreSet>;
  treeStamp: number;
  /** The daemon's boot id from the last hello: a new one means everything may have moved. */
  boot: string | null;
}
export interface StoreDeps {
  fetchSet(id: string, threadId: string): Promise<StoreSet>;
  fetchAll(): Promise<StoreSet[]>;
}

export function createWorkspaceStore(d: StoreDeps) {
  let state: StoreState = { sets: {}, treeStamp: 0, boot: null };
  const subs = new Set<() => void>();
  const put = (next: StoreState) => {
    state = next;
    for (const s of subs) s();
  };
  const setOne = (s: StoreSet) => put({ ...state, sets: { ...state.sets, [s.id]: s } });
  const refetchAll = async () => {
    const all = await d.fetchAll();
    put({ ...state, sets: Object.fromEntries(all.map((s) => [s.id, s])) });
  };
  return {
    get: () => state,
    subscribe(fn: () => void) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
    refetchAll,
    async handle(e: WorkspaceEvent): Promise<void> {
      if (e.type === "resync") return refetchAll();
      if (e.type === "workspace.branches") return put({ ...state, treeStamp: state.treeStamp + 1 });
      if (e.type === "workspace.change") {
        const held = state.sets[e.setId];
        if (held && e.version <= held.version) return;
        return setOne(await d.fetchSet(e.setId, e.threadId));
      }
      if (e.type !== "hello") return;
      put({ ...state, boot: e.boot });
      for (const h of e.sets) {
        const held = state.sets[h.setId];
        if (held?.version === h.version) continue;
        setOne(await d.fetchSet(h.setId, held?.threadId ?? ""));
      }
    },
  };
}
