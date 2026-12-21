// The replayer panel's fires, handed to the graph page's canvas (the panel is hosted away from the renderer). A fire is the node ids of one change's path; nothing else on the canvas changes.
type Listener = (ids: string[], wolf?: string) => void;
const listeners = new Set<Listener>();

export const replayBus = {
	fire(ids: string[], wolf?: string): void { for (const l of [...listeners]) l(ids, wolf); },
	subscribe(l: Listener): () => void { listeners.add(l); return () => { listeners.delete(l); }; },
};
