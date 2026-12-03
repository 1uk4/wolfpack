# 0038. A subagent is a child thread with its own summary type; spawn rules

Status: accepted (work-wolfpack-pg7Obfe, feature F13 task 8). Follows `docs/architecture/design/restructure/04-thread.md` sections 5 and 6, ADR 0036.

## Decision

1. **Summary types.** `ThreadSummary` keeps the fields every thread has (id, wolf, kind, title, boundWorkItem, openerThreadId, closed, archived, status, turnStartedAt, workspace, boundItem, settings). The subagent-only fields move to `SubagentSummary` (`ThreadSummary` plus `parentThreadId`, required, and `agent`, `state`, `queuePosition`, `startedAt`, `runStartedAt`, `finishedAt`, `step`, `tokens`, `taskId`). `GET /v1/threads/:id/children` and `listChildren` answer `SubagentSummary`.
2. **Wire compatibility.** Nothing on the wire changes shape: a child's JSON is the same object as before. Where one route or event carries either kind (`GET /v1/threads`, `GET /v1/threads/:id`, `thread-updated`, `ThreadDetail`) the schema is `AnyThreadSummary`: `SubagentSummary` with `parentThreadId` optional. Home and feature threads never carry the child fields. The client's `listThreads` and the console's subagent modal use `AnyThreadSummary`; this is a type change only. Deviation: the only runtime tightening is `parentThreadId` required on `/children` (every child has a parent).
3. **Depth stays 1.** The spawn tools (`SPAWN_TOOLS`) are never in a child's tool list, and `spawn` refuses a call from a subagent conversation (`subagents.test.ts`, "a child that spawns").
4. **Spawning from home needs a workspace.** From the home thread, `spawn` is refused unless the call passes `cwd`, the agent profile pins its own cwd, or the home thread has a focus. The wolf's own directory is no longer a silent default. A feature thread keeps its worktree default.
5. **Caps are settings, read-only.** The per-wolf cap (`subagents.maxRunning`, default 3) and the per-host cap (`WOLFPACK_SUBAGENT_HOST_MAX`, default 6) stay in wolfd config and the host slot directory. `GET /v1/wolves/:name/settings` carries them as `subagentCaps: {perWolf, perHost}`; the field is not in `editable`. No pack field.
6. **Shell workspace default.** wolfd sets `WOLFPACK_THREAD_ID` (the thread id the command runs for) in every agent shell. The CLI defaults `--workspace` to it; an explicit flag wins; outside an agent shell it is none. Open question 3 default, taken as written: the value is the spawning thread's id.
7. **Mid-build card.** `MidBuildCards` (`wolfd/mid-build-card.ts`) raises one card, tool `mid_build`: "Add to this feature" (a task under the focused feature), "File elsewhere" (an item at the chosen target, blank = the inbox) and "Detour" (nothing created, focus unchanged). One pending slot per thread. Settings in `home-settings.json`, both off by default: `autoFileTarget` (files without a card; wins when both are set) and `autoDetour`. `saveHomeSettings` keeps these keys.

## Left for later

- T6: the classifier that decides what is new work, the precedence rule over the one pending slot, and the card-raising tool and answer path that call `raise` and `settle`; the real Work API client behind `MidBuildWork`; the detour spawn behind `detour`. A UI for the two auto settings (F17).
