/** The phone route's live flag: the panel writes it, the pane header's actions read it (one header, not two). */
import { useSyncExternalStore } from "react";
let on = false;
const subs = new Set<() => void>();
export function setPanelLive(v: boolean): void {
  if (v === on) return;
  on = v;
  subs.forEach((s) => s());
}
export const usePanelLive = (): boolean =>
  useSyncExternalStore(
    (l) => {
      subs.add(l);
      return () => void subs.delete(l);
    },
    () => on,
    () => false,
  );
