// The console's hub prefs keys: one key per concern, because the hub caps each key at 32 KB (13-console.md §3).
// Hub key rule: [a-z0-9][a-z0-9._-]{0,63}; at most 32 keys per person. Values are read and written through `client.prefs`.
export const PREF_KEYS = {
  /** Console settings (theme, behaviour toggles). Replaces src/store/settings. */
  settings: "console.settings",
  /** Graph render settings. Replaces src/store/render-settings and the hub-then-local `graph.render-settings`. */
  renderSettings: "console.render-settings",
  /** Graph groups. Replaces src/store/graph-groups. */
  graphGroups: "console.graph-groups",
  /** Graph node positions. Replaces src/store/graph-positions. */
  graphPositions: "console.graph-positions",
  /** Unsent composer drafts per thread. Replaces the drafts in src/store/chats. */
  composerDrafts: "console.composer-drafts",
  /** Sidebar open/collapsed state and sections. */
  sidebar: "console.sidebar",
  /** Systems switched off on this account (13-console.md §2); all on by default. */
  hiddenSystems: "console.hidden-systems",
  /** Where the thread view reads: "sdk" (default) or "api" (the old console routes, removed in F17c). */
  threadSource: "console.thread-source",
} as const;

export type PrefKey = (typeof PREF_KEYS)[keyof typeof PREF_KEYS];
