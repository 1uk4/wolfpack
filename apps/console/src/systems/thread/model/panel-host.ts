/** Pure model of the thread's right-panel host (TH-01.11): the choice is remembered per thread. Ported from the old src/core/ui/panel-host. */

export const RIGHT_PANEL_KEY = "wolfpack.right-panel.v1";
export const PANEL_OPEN_KEY = "wolfpack.memory-panel.open.v1";
const MAX_SELECTIONS = 50;

// The open flag of the right column, shared by the host and the context chip (TH-02.30). Remembered in localStorage.
let openFlag: boolean | null = null;
const listeners = new Set<() => void>();
const readStored = (): boolean => {
  try {
    return localStorage.getItem(PANEL_OPEN_KEY) !== "0";
  } catch {
    return true;
  }
};
export function isPanelOpen(): boolean {
  return (openFlag ??= readStored());
}
export function setPanelOpen(open: boolean): void {
  openFlag = open;
  try {
    localStorage.setItem(PANEL_OPEN_KEY, open ? "1" : "0");
  } catch {
    /* private mode */
  }
  listeners.forEach((l) => l());
}
export function subscribePanelOpen(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

// The phone's panel is a Sheet, closed by default and not remembered (the desktop flag above is).
let phoneFlag = false;
const phoneListeners = new Set<() => void>();
export const isPhonePanelOpen = (): boolean => phoneFlag;
export function setPhonePanelOpen(open: boolean): void {
  phoneFlag = open;
  phoneListeners.forEach((l) => l());
}
export function subscribePhonePanelOpen(l: () => void): () => void {
  phoneListeners.add(l);
  return () => {
    phoneListeners.delete(l);
  };
}

/** A mounted panel host: which panels it offers and how to show one. */
export interface PanelProvider {
  available(id: string): boolean;
  open(id: string, props: unknown): void;
}
let provider: PanelProvider | null = null;
export function registerPanelProvider(p: PanelProvider): () => void {
  provider = p;
  return () => {
    if (provider === p) provider = null;
  };
}
/** Show panel `id` with `props`. False (and nothing happens) for an unknown or unavailable panel, or outside a mounted host. */
export function openPanel(id: string, props?: unknown): boolean {
  if (!provider || !provider.available(id)) return false;
  provider.open(id, props);
  return true;
}

/** Stored shape: { [threadId]: panelId }. Anything malformed reads as empty. */
export function parseSelections(raw: string | null | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
    const out: Record<string, string> = {};
    for (const [k, id] of Object.entries(v)) if (typeof id === "string" && id !== "") out[k] = id;
    return out;
  } catch {
    return {};
  }
}

/** The panel to show: the stored choice if it is still there, else the first one. */
export function resolveSelected(stored: string | undefined, availableIds: readonly string[]): string | null {
  if (stored && availableIds.includes(stored)) return stored;
  return availableIds[0] ?? null;
}

/** Record `id` as the thread's panel; the touched thread moves to the end and only the `cap` most recent threads survive. */
export function withSelection(stored: Record<string, string>, threadId: string, id: string, cap = MAX_SELECTIONS): Record<string, string> {
  const { [threadId]: _drop, ...rest } = stored;
  const next = { ...rest, [threadId]: id };
  const keys = Object.keys(next);
  return keys.length <= cap ? next : Object.fromEntries(keys.slice(keys.length - cap).map((k) => [k, next[k]!]));
}
