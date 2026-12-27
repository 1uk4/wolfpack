/** The update vocabulary the pack inventory and hub-updates wire schemas share. The state machine that uses it lives in @wolfpack/client/runtime (update-state). */
export const UPDATE_TARGETS = ["app", "pack"] as const;
export type UpdateTarget = (typeof UPDATE_TARGETS)[number];
export const UPDATE_STAGES = ["idle", "checking", "available", "downloading", "ready", "installing", "updated", "failed", "manual", "paused", "stale"] as const;
export type UpdateStage = (typeof UPDATE_STAGES)[number];
export const UPDATE_CHANNELS = ["stable", "main"] as const;
export const UPDATE_AUTO = ["on", "off", "stale"] as const;
