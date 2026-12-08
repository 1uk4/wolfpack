/**
 * THE SERVER-SIDE SURFACE — the only src module (besides the core barrel)
 * that app/ may import. Route handlers and server components come through
 * here; nothing under app/ touches src/store or src/agent directly.
 */

export * from "./thread/events-stream.ts";
export * from "./kb/graph-positions.ts";
export * from "./response-cache.ts";
export * from "./settings/stores.ts";
export { readRenderSettings, writeRenderSettings } from "../store/render-settings.ts";
export { readGraphGroups, writeGraphGroups } from "../store/graph-groups.ts";
// The settings record + prompt overrides (settings-storage wave, 2026-09-19).
// The *Record aliases keep the app/api/settings routes explicit about which
// seam they touch (the raw record, not the chat-section convenience view).
export {
	readSettings as readSettingsRecord,
	writeSettings as writeSettingsRecord,
	settingsStore,
} from "../store/settings.ts";

// Key reads (work-wolfpack-u6GH2kk): the Pack key file first, then the real env. Read-only; nothing is seeded into process.env.
export * from "./settings/keys.ts";
export * from "./settings/settings-body.ts";
export * from "./settings/model-catalog.ts";

// The ConsoleClient seam (client-rewire wave): the factory + the thin
// Response handlers the /api/wolves routes and the wolf pages share.
export * from "./thread/console-client.ts";
export { buildSignedCookie, isHttpsFor } from "./thread/signed-cookie.ts";
export * from "./thread/thread-api.ts";
export * from "./kb/memory-api.ts";
export * from "./kb/render-settings-api.ts";
export * from "./kb/groups-api.ts";
export * from "./thread/needs-you-api.ts";
export * from "./pack/devices-api.ts";
export * from "./pack/presence-api.ts";
export * from "./pack/machines-api.ts";
export * from "./settings/prompts-api.ts";
export * from "./settings/settings-overview-api.ts";
export * from "./settings/wolf-settings-api.ts";
// Pack health (work-wolfpack-LUQ7C2B): probes + restarts that never go through the hub.
export * from "./pack/health-api.ts";
export * from "./pack/pack-health.ts";
export * from "./pack/pack-actions.ts";
export * from "./thread/session-witness.ts";
export * from "./pack/domains-api.ts";
export * from "./pack/live-activity-api.ts";
export * from "./pack/keys-api.ts";
export * from "./pack/model-options.ts";
export * from "./work/approvals-api.ts";
// Named re-exports so app/ route handlers import through the barrel (import/no-restricted-paths).
export { attachmentLimit } from "./thread/attachment-limit.ts";
export { createSubscriptionHandler } from "./pack/subscription-api.ts";
export { hubPublicUrl } from "./pack/hub-public-url.ts";
export { createUpdatesHandler } from "./pack/updates-api.ts";
export { createReleaseNotes } from "./pack/release-notes.ts";
export * from "./pack/activity-history-api.ts";
export * from "./pack/graph-api.ts";
export * from "./pack/branches-api.ts";
