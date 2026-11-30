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

Visibility first: no default hides or deletes.

Every auto option is off by default.

One API: the CLI, console and wolves all use /v1; the console is a static app.

Workspace tooling lives in the workspace (`.wolfpack/commands.yaml`), not in the product CLI.

## Design order

Bare bones first. Each step follows the one before it.

| # | Step | State |
|---|---|---|
| 1 | Workspace | draft settled |
| 2 | Work item | draft settled |
| 3 | Pack, wolves, machines | draft settled |
| 4 | Thread / session | draft settled |
| 5 | Kinds and stages | draft settled |
| 6 | API contract | draft settled |
| 7 | CLI | draft settled |
| 8 | Memory | draft settled |
| 9 | Knowledge | draft settled |
| 10 | Usage | draft settled |
| 11 | Graph | draft settled |
| 12 | Activity | draft settled |
| 13 | Console split | draft settled |

## Files

- `01-workspace.md`: the workspace design (draft settled).
- `02-work-item.md`: the work item design (draft settled).
- `03-pack.md`: the pack, wolves and machines design (draft settled).
- `04-thread.md`: threads, sessions, focus and mid-build work (draft settled).
- `05-kinds-and-stages.md`: roles and phases for kinds and stages (draft settled).
- `06-contract.md`: the API contract (draft settled).
- `07-cli.md`: the CLI (draft settled).
- `08-memory.md`: memory, filing, graduation and the KB contract (draft settled).
- `09-knowledge.md`: the KB store, curator, search and management (draft settled).
- `10-usage.md`: usage recording, prices, filters and budgets (draft settled).
- `11-graph.md`: the live pack graph (draft settled).
- `12-activity.md`: activity history (draft settled).
- `13-console.md`: the console split, offline and hub-optional (draft settled).
- `current-api.md`: snapshot of today's API, for reference.
