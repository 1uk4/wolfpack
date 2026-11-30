# Restructure design

**Status:** design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`

## Goal

One API. Systems and plugins on top of it. No dependency on git.
It runs distributed (a hub with remote machines) or all-local, with the same contract.

## Levels

| Level | What it is |
|---|---|
| Pack | The owner's whole setup: wolves, machines, the hub. |
| Workspace | A named place for work: standards, roles, gates, one storage adapter. |
| Area | A part of a workspace (for example console, hub, memory). |
| Work item | The unit of work: initiative, feature, task, issue, spike, idea. |

A wolf is a persona (its own budget, memory and models). It can work in any workspace. The workspace is set per thread.

## Principle

Standard defaults, always customizable: every limit, prompt and rule ships with a sensible default and is editable in settings; nothing is hardcoded.

## Design order

Bare bones first. Each step follows the one before it.

| # | Step | State |
|---|---|---|
| 1 | Workspace | draft settled |
| 2 | Work item | draft settled |
| 3 | Pack, wolves, machines | draft settled |
| 4 | Thread / session | in design |
| 5 | API contract | not started |
| 6 | CLI | not started |
| 7 | Memory | not started |
| 8 | Knowledge | not started |
| 9 | Usage | not started |
| 10 | Graph, then console | not started |

## Files

- `01-workspace.md`: the workspace design (draft settled).
- `02-work-item.md`: the work item design (draft settled).
- `03-pack.md`: the pack, wolves and machines design (draft settled).
- `current-api.md`: snapshot of today's API, for reference.
