# 0115: Console nav regroup, Threads, Work, Knowledge, Settings

Status: accepted (work-wolfpack-P3mYbAd)

## Context

The sidebar lists one entry per system (Graph, Knowledge, Memory, Activity, Pack, Updates, Usage, Settings, ...). Related pages are scattered, and the graph's own card duplicates what a docked panel does better.

## Decision

- **Four entries:** Threads, Work, Knowledge, Settings.
- **Knowledge** is the graph plus a docked SidePanel with tabs Knowledge, Memory and Activity, open on Knowledge by default. The panel replaces the graph's own GraphPane card on that page.
- **Settings** tabs: Pack, Updates, Usage, Workspace (Pack's domains section) and General (Appearance and the rest). Usage moves under Settings.
- **Needs you** is a pinned section at the top of Threads.
- **`/graph`** stays only as a redirect to `/kb`, carrying `focus`.
- **Plugins stay separate in code.** Grouping goes through a `group` field on nav entries and an optional `panel` view per system manifest. Knowledge, Memory and Activity remain three plugins.
- **Old hashes redirect** (table in `shared/shell/hash-redirects.ts`): `#/graph`, `#/knowledge` to `#/kb`; `#/memory` and `#/activity` to `#/kb?tab=...`; `#/pack` to `#/settings?tab=pack` (Pack's own `tab` becomes `wolfTab`; `section=domains` goes to `tab=workspace`); `#/updates`, `#/pack/updates` and `#/usage` to their Settings tabs; `#/needs-you` to `#/threads`. Rows ship inactive and are switched on as each target page lands. Redirects apply in `resolveHash`, the pane layout parser and the visible hash on load.

## Consequences

- The groundwork changes nothing visible: `group` and `panel` are not rendered yet.
- Later tasks build the pages, then flip the matching redirect rows on.
- Old bookmarks keep working through `old-paths.ts` and then the hash table.
