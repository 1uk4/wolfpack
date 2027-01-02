# 0115: Console nav regroup, Threads, Work, Knowledge, Settings

Status: accepted (work-wolfpack-P3mYbAd, work-wolfpack-hoOfU9f, work-wolfpack-X3CmrTF, work-wolfpack-FXYtuWp, work-wolfpack-IDUNIov, work-wolfpack-mgjZXwj, work-wolfpack-kgett4B, work-wolfpack-lS8MQH2, work-wolfpack-UKNDQ7r, work-wolfpack-dhB6f1O). Supersedes 0101. Superseded in part by [0132](0132-needs-you-page.md): the pinned Needs you section and the `#/needs-you` redirect.

## Context

The sidebar listed one entry per system (Graph, Knowledge, Memory, Activity, Pack, Updates, Usage, Settings, ...). Related pages were scattered, and the graph's own card duplicated what a docked panel does better.

## Decision

- **Four sidebar entries:** Threads, Work, Knowledge, Settings.
  - The wolf row is the home thread.
  - Needs you is a pinned section at the top of the Threads list (and the phone bar shows the groups). The bell is gone; a single notifier module raises the OS notifications.
- **Settings** has tabs: Pack, Updates, Usage, Workspace (Pack's domains section) and General.
- **Knowledge (`/kb`)** is the graph with a docked panel.
  - The panel has tabs Knowledge, Memory and Activity, open on Knowledge. On a phone it is a bottom Sheet (70dvh) with the tab row as its header.
  - Selection is two-way: picking a node opens its entry in the panel, and a panel entry focuses its node.
  - The graph's own card, and the `graph.overlay` and `graph.toolbar` slots, are removed; the panel reopen button sits in the graph toolbar.
- **Chat bar rework.**
  - One wolf mark in the header, wolf-colour accents.
  - Auto-ship and the model tier (named models) moved into the cog menu.
  - A drop overlay for files.
  - The `chatbar.controls` slot is removed.
- **Thread page:** the subagent strip is removed.
- **Plugins stay separate in code.** Knowledge, Memory and Activity remain three plugins. Grouping uses a `group` field on nav entries and an optional `panel` view per manifest.
- **Redirects** (`shared/shell/hash-redirects.ts`), all active:
  - `#/graph`, `#/knowledge` to `#/kb`, carrying the query.
  - `#/memory` to `#/kb?tab=memory`; `#/activity` to `#/kb?tab=activity`. Both are exact: `#/memory/topic` is a real route and is left alone.
  - `#/pack` to `#/settings?tab=pack`; Pack's own `tab` becomes `wolfTab`.
  - `#/pack?section=domains` to `#/settings?tab=workspace`.
  - `#/pack/<x>` to `#/settings?tab=pack&section=<x>`.
  - `#/updates` and `#/pack/updates` to `#/settings?tab=updates`.
  - `#/usage` to `#/settings?tab=usage`.
  - `#/needs-you` to `#/threads`.
  - The carried query never repeats `tab`.
  - Redirects apply in `resolveHash`, the pane layout parser and the visible hash on load.

## Consequences

- Old bookmarks keep working through `old-paths.ts` and then the hash table.
- 0101's slot-hosting of Activity in the graph no longer exists; Activity is a panel tab.
