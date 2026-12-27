// Event types an older hub does not know: asking for one makes `GET /v1/events` answer 400 "unknown event type" and kills the whole shared stream.
// A gated type is left out of the `types` query until a feature proves the hub supports it (presence.load: a watch PUT answered 2xx; message.*: the message list says `live`; pack.skills-changed: the pack skill list answered).
import { onCacheDrop } from "../query/cache-drop";

const supported = new Set<string>();
const listeners = new Set<() => void>();

/** Event types that are only asked for once the hub is known to support them. */
export const GATED_TYPES: ReadonlySet<string> = new Set(["presence.load", "message.*", "pack.skills-changed"]);

export const typeSupported = (type: string): boolean => !GATED_TYPES.has(type) || supported.has(type);
export function setTypeSupported(type: string, on: boolean): void {
  if (supported.has(type) === on) return;
  if (on) supported.add(type);
  else supported.delete(type);
  for (const fn of [...listeners]) fn();
}
// What one hub supports says nothing about the next: an unpair or another pairing forgets it.
onCacheDrop(() => {
  for (const type of [...supported]) setTypeSupported(type, false);
});
export function onSupportChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
