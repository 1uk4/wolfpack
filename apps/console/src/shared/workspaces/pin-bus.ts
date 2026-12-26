/** Pinned changes waiting for the next message: the Workspaces page adds, the composer shows them as removable chips and sends their text. */
import type { PinBadge } from "./pin.ts";

let pins: readonly PinBadge[] = [];
const subs = new Set<() => void>();
const set = (next: readonly PinBadge[]) => {
  pins = next;
  for (const s of subs) s();
};
export const getPins = (): readonly PinBadge[] => pins;
export const subscribePins = (fn: () => void): (() => void) => {
  subs.add(fn);
  return () => void subs.delete(fn);
};
/** A pin of the same text replaces the old one. */
export function pinToComposer(b: PinBadge): void {
  set([...pins.filter((p) => p.text !== b.text), b]);
}
export const unpin = (text: string): void => set(pins.filter((p) => p.text !== text));
export const clearPins = (): void => set([]);
/** The message text with the pinned references appended on their own line. */
export function withPins(text: string, list: readonly PinBadge[]): string {
  return list.length === 0 ? text : `${text}${text ? "\n\n" : ""}${list.map((p) => p.text).join(" ")}`;
}
