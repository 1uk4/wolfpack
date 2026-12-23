// The replayer panel's fires, handed to the graph page's canvas (the panel is hosted away from the renderer). A fire is the node ids of one change's path; nothing else on the canvas changes.
type Listener = (ids: string[], wolf?: string) => void;
const listeners = new Set<Listener>();

type WolvesListener = (names: string[] | null) => void;
const wolfListeners = new Set<WolvesListener>();

export const replayBus = {
  /** The wolves a playing batch names (null: replay stopped). */
  wolves(names: string[] | null): void {
    for (const l of [...wolfListeners]) l(names);
  },
  subscribeWolves(l: WolvesListener): () => void {
    wolfListeners.add(l);
    return () => {
      wolfListeners.delete(l);
    };
  },
  fire(ids: string[], wolf?: string): void {
    for (const l of [...listeners]) l(ids, wolf);
  },
  subscribe(l: Listener): () => void {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
};
