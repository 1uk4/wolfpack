// The KB log's hover bus (ported from the old kb-life-store): a log row sets what it names, the graph page rings it on the map.
export interface KbHoverFocus {
  wolf?: string;
  target?: { kind: string; id: string; domain?: string };
  topicId?: string;
  curator?: boolean;
  sectionPath?: string[];
}

let hover: KbHoverFocus | null = null;
const subs = new Set<() => void>();

export function setKbHover(f: KbHoverFocus | null): void {
  hover = f;
  subs.forEach((fn) => fn());
}
export const getKbHover = (): KbHoverFocus | null => hover;
export function subscribeKbHover(fn: () => void): () => void {
  subs.add(fn);
  return () => void subs.delete(fn);
}
