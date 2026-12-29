// Per-api state of the live-load watch probe (a service file may not hold module-level state; see the lint rule wp/no-module-state).
// Keyed by the api client, so two hubs never share the old-hub flag.
export interface WatchState {
  oldHub: boolean;
  probe: Promise<void> | undefined;
}
let states = new WeakMap<object, WatchState>();
export function watchState(api: object): WatchState {
  let s = states.get(api);
  if (!s) states.set(api, (s = { oldHub: false, probe: undefined }));
  return s;
}
/** For tests: forget every remembered old hub and in-flight probe. */
export const resetWatchState = (): void => {
  states = new WeakMap();
};
