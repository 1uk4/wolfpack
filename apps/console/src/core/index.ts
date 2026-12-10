/**
 * THE CORE PUBLIC API — the only module the shell (app/, components/) may
 * import. Everything exported here is browser-safe: pure logic + types,
 * no node builtins, no fs, no network.
 *
 * Server-side surfaces (chat streaming, store reads) live behind
 * src/server's barrel instead — the import law (eslint.config.mjs):
 *
 *   components/**  →  "@/src/core"        (this barrel, ONLY)
 *   app/**         →  "@/src/core" + "@/src/server"
 *
 * The storage PORT TYPES are types-only and browser-safe, hence re-exported.
 */

// Must stay the first import: copies the pre-rename localStorage keys before any read.
export * from "../shared/contracts.ts";
export * from "./ui/ports.ts";
export * from "./graph/render-settings.ts";
export * from "./graph/privacy.ts";
export * from "./graph/live/live-state.ts";
export * from "./graph/live/motion-mode.ts";
export * from "./graph/live/live-targets.ts";
export * from "./graph/work-node-thread.ts";
export * from "./graph/live/kb-life.ts";
export * from "./graph/live/kb-nerve.ts";
export * from "./graph/live/kb-dot-size.ts";
export * from "./graph/live/kb-life-log.ts";
export * from "./graph/live/live-physics.ts";
export * from "./graph/live/feed.ts";
export * from "./graph/live/activity-panel.ts";
export * from "./graph/live/memory-tab.ts";
export * from "./graph/live/focus-thread.ts";
export * from "./graph/simple-settings.ts";
export * from "./graph/label-lod.ts";
export * from "./graph/groups.ts";
export * from "./ui/mobile-layout.ts";

export * from "../shared/thread/question-core.ts";
// The event bus (push architecture, 2026-10-02): vocabulary + emit/subscribe
// for every layer; the browser shell consumes the types + the runtime names
// through this barrel (shell law: pure core via @/src/core only).
export * from "./thread/events.ts";
export * from "./graph/layout.ts";
export { settleAroundHome, homeClearRadius } from "./graph/home-repel.ts";
export * from "./graph/recentre.ts";
export * from "./graph/route-layout.ts";
export * from "../shared/thread/pending.ts";
export * from "./thread/math-delims.ts";
export * from "./ui/escape-html.ts";
// Wave B (owner-approved 2026-09-26): the native record (LhMessage),
// compaction and the input-events contract — all pure logic, browser-safe.
export * from "../shared/thread/native-messages.ts";
export * from "../shared/thread/compaction.ts";
export * from "./thread/input-events.ts";
// Wave D (owner-approved 2026-09-26): the client view model — the grouping
// canon (one continuous assistant document, step separators) ported from
// the deleted server projection to the client side. Pure, browser-safe.
export * from "./thread/view.ts";
export * from "./thread/tool-parts.ts";
export * from "./settings/prices.ts";
export * from "./ui/fuzzy.ts";
export * from "../shared/thread/subagents.ts";
export * from "./thread/wolf-pins.ts";
export * from "./ui/palette.ts";
// settings.ts + settings-resolution.ts (settings-storage wave, 2026-09-19):
// the user-settings record's shape/sanitizer (pure) and its fully-resolved
// view. Browser-safe — the Wave-4 panel imports these directly.
export * from "../shared/settings/settings.ts";
export * from "./settings/settings-resolution.ts";
export * from "./thread/session-find.ts";
export * from "./thread/session-navigation.ts";
// auth-keys.ts: the model-provider key table (provider id → env var) — pure, browser-safe.
export * from "./settings/auth-keys.ts";
// keyboard.ts: the shortcut registry + binding normalization (pure, browser-safe).
export * from "../shared/ui/keyboard.ts";
export * from "../shared/chat-bar/bar-eye.ts";
export * from "../shared/chat-bar/bar-geometry.ts";
export * from "./ui/bar-visibility.ts";
export * from "../shared/thread/home-thread.ts";
// Pure, browser-safe.
// thread-adapter.ts: the ConsoleClient (@wolfpack/client) ↔ session-model
// seam — ThreadEvent → wire events, ThreadMessage → native record. Pure.
export * from "../shared/thread/thread-adapter.ts";
export * from "./thread/objects.ts";
// needs-you.ts: the cross-wolf pending-card list + the notification trigger logic. Pure.
export * from "../shared/thread/needs-you.ts";
export * from "./thread/reply-notify.ts";

// chat-bar.ts: the floating chat bar's attached-thread model + switcher list. Pure.
export * from "../shared/thread/chat-bar.ts";
export * from "../shared/thread/den-strip.ts";
export * from "../shared/thread/page-pending.ts";
// bar-icon.ts: the collapsed chat icon's position, clamping, edge snapping and drag threshold. Pure.
export * from "../shared/thread/bar-icon.ts";
export * from "../shared/thread/phone-viewport.ts";
export * from "./graph/graph-layout.ts";
export * from "./thread/thread-cards.ts";
export * from "./thread/tool-rows.ts";
export * from "./thread/handoff.ts";
export * from "../shared/kb/kb.ts";
export * from "./graph/graph-activity.ts";
// The KB graph (graph home): the librarian's graph payload → canvas data,
// domain colours, node styles, cards; and the console's own persistence
// rules (positions, camera). Pure, browser-safe.
export * from "./graph/kb-graph-model.ts";
export { progressShare } from "./graph/feature-progress.ts";
export * from "./graph/graph-persistence.ts";
export * from "./graph/graph-pane.ts";
export * from "./kb/entry-view.ts";
export * from "./work/work-view.ts";
export * from "./kb/item-document.ts";
export * from "../shared/kb/memory-panel-model.ts";
export * from "../shared/kb/topics-model.ts";
export * from "./ui/panel-host.ts";
export * from "./work/task-graph.ts";
export * from "./work/task-graph-layout.ts";
export * from "./work/task-progress.ts";
export * from "./work/stage-phase.ts";
export * from "./work/feature-progress.ts";
export { coalescedRefresh } from "./ui/coalesced-refresh.ts";
export * from "../shared/thread/thread-lists.ts";
export * from "../shared/thread/thread-color.ts";
export * from "./work/work-table.ts";
export * from "./kb/graduate.ts";
export * from "./work/work-select.ts";
export * from "./work/work-connectors.ts";
export * from "./graph/branch-graph.ts";
export { graphKey, newestRequest } from "./graph/graph-fetch.ts";
export * from "./work/work-id-link.ts";
export * from "./settings/wolf-settings-form.ts";
// pack-sections.ts: the Pack panel sections, badges and entry summary. Pure.
export * from "../systems/pack/model/pack-sections.ts";
export type { Tone, HealthLink, HealthSnapshotView, InventoryRowView, InventoryState } from "../systems/pack/model/pack-health-view.ts";
export { ageText, BACK_MS, packSummary } from "../systems/pack/model/pack-health-view.ts";
export { groupByHost, hostId } from "../systems/pack/model/pack-hosts.ts";
export type { HostInfo, HostCard } from "../systems/pack/model/pack-hosts.ts";
export { createHealthConnection } from "./pack/pack-health-connection.ts";
export type { HealthConnectionDeps } from "./pack/pack-health-connection.ts";
// machine-card.ts: the Machines section's card rules. Pure.
export * from "./pack/machine-card.ts";
export * from "../systems/pack/model/pack-devices.ts";
// machine-commands.ts: the browser client for the hub command channel (Machines and Keys sections).
export * from "./pack/machine-commands.ts";
export * from "../shared/pack/keys-model.ts";
export * from "./pack/keys-seal.ts";
export * from "./pack/wolves-model.ts";
export * from "./pack/wolf-prompt-scopes.ts";
export * from "../systems/pack/model/wolf-path.ts";
export { buildGraphs, type FlowRow, type PromptGraph } from "./settings/prompt-flows.ts";
export { behindFromInventory, updateWarnings, updateFinished, updateOffered, updateOutcome, updateQuestion, rollbackOffered, rollbackOutcome, rollbackQuestion } from "../systems/pack/model/pack-health-view.ts";
export type { HealthActionsView, UpdateUnitView } from "../systems/pack/model/pack-health-view.ts";
// Named re-exports so components/ and app/ import through the barrel (import/no-restricted-paths).
export { RELAY_ATTACHMENT_BYTES } from "./thread/attachment-budget.ts";
export { buildDepDrawList } from "./graph/dep-draw-list.ts";
export type { DepArrow, DepRouteSelection } from "./graph/dep-draw-list.ts";
export { DEP_COLORS, DEP_STYLE, DEP_SPRING_STRENGTH, ROUTE_DONE_COLOR } from "./graph/dep-palette.ts";
export { reconcileCursor, rawWorkId, routeForNode, toRouteSelection } from "./graph/dep-route-adapter.ts";
export { cursorChoose, cursorNext, cursorPrev, startCursor } from "./work/work-route.ts";
export type { RouteCursor, WorkRoute } from "./work/work-route.ts";
export { dataStore, StoreHttpError } from "./data-store.ts";
export { dependencyEdges, HOST_LABEL } from "./settings/prompt-flows.ts";
export type { GraphNodeDef } from "./settings/prompt-flows.ts";
export {
	HUB_COOKIE,
	HUB_COOKIE_HOST,
	PAIR_PATH,
	clearHubToken,
	readHubToken,
	saveHubToken,
	syncHubCookie,
	tokenFromHash,
	tokenFromPairingInput,
	withHubAuth,
} from "./ui/hub-auth.ts";
export { EVENT_LABEL, parseSubagentMessage, resolveChild } from "./thread/subagent-message.ts";
export type { SubagentOrigin } from "./thread/subagent-message.ts";
export { parseThreadMessage } from "./thread/thread-message.ts";
export type { ThreadMessageOrigin } from "./thread/thread-message.ts";
export * from "./graph/live/thread-key.ts";
export * from "./graph/live/focus.ts";
export * from "../shared/thread/wolf-color.ts";
export * from "./activity/history-query.ts";
