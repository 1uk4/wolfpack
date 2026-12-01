# Restructure design

**Status:** design, verified against the code and frozen as of 2026-12-01. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`

This folder is the design for restructuring Wolfpack, plus one build plan. Read this page first. Then read the system docs you need.

## Why

Today the product grew by adding parts, and the parts no longer line up:
- **Many APIs.** Work has three shapes and two auth styles. The console has 91 proxy routes in front of the hub. The CLI, console and wolves each reach the hub their own way.
- **Hardcoded names.** Kind and stage names are copied into 15 or more places, with at least 7 disagreeing copies of "done".
- **Hidden cost and limits.** Memory spends most of its money resending its whole store, and the thresholds are hardcoded and invisible.
- **Direct writes.** Some KB tools write around the writer queue, so revisions arrive late.
- **Hub dependence.** If the hub or the link is down, work stops, and a phone cannot connect.
- **Git dependence.** Work and workspaces assume git.

The restructure fixes these with one contract and a small number of systems on top of it.

## Shape

**Systems.** Each system has a library, its `/v1` routes, a CLI group and one doc here. Systems: workspace, work, pack, thread, memory, knowledge, usage, graph, activity, and the console that shows them.

**One `/v1` API.** The CLI, the console, wolves and machines all use it, through one SDK. The console is a static app that talks to the hub only through that SDK.

**Two deployments, one contract.**
- **Distributed:** a hub plus remote machines.
- **All-local:** everything on one machine, the same routes.

**Hub-optional.** The hub is preferred, not required. If it is down, wolves keep running, read local copies (the KB mirror, a local work copy) and queue their writes in a durable outbox. Shared things pause. Conflicts stop and raise a card. Details: `13-console.md`, section "Hub-optional".

**Principles.**
- Standard defaults, always customizable: every limit, prompt and rule ships with a sensible default and is editable in settings.
- Visibility first: no default hides or deletes.
- Every auto option is off by default. The one exception is the KB curator, which is on.
- Workspace tooling lives in the workspace (`.wolfpack/commands.yaml`), not in the product CLI.

## Levels

| Level | What it is |
|---|---|
| Pack | The owner's whole setup: wolves, machines, the hub. |
| Workspace | A named place for work: standards, roles, gates and one storage adapter. |
| Work item | The unit of work: initiative, feature, task, issue, spike or idea. |

A wolf is a persona with its own budget, memory and models. It can work in any workspace. The workspace is set per thread, by its focus.

## What lives where

| Where | What |
|---|---|
| Client (a machine) | Wolves and their threads, dens (memory topics), the KB mirror, a local work copy, the usage ledger, the outbox. Transcripts stay here. |
| Hub | The pack record, workspaces, work items and their ledger, the Record, the KB and its curator, graduation, activity history, usage summaries, tokens and pairing, the static console. |
| Synced | Pack config (by ETag), the KB mirror (by `kb.changed`), work events (SSE), daily usage totals, and queued writes (the outbox, replayed in order). |

## The systems

| # | Doc | In one line |
|---|---|---|
| 1 | [`01-workspace.md`](01-workspace.md) | What a workspace is, its adapters and settings, and graduation on the hub. |
| 2 | [`02-work-item.md`](02-work-item.md) | One work item schema, hierarchy, stages, the Record, and the one work API. |
| 3 | [`03-pack.md`](03-pack.md) | The pack, wolves and machines: config files, identity, presence and tokens. |
| 4 | [`04-thread.md`](04-thread.md) | Threads and sessions as one thing, focus, retention, and mid-build work. |
| 5 | [`05-kinds-and-stages.md`](05-kinds-and-stages.md) | Free kind and stage names per workspace, with code reading roles and phases. |
| 6 | [`06-contract.md`](06-contract.md) | The `/v1` conventions, route map and events, for hub and all-local. |
| 7 | [`07-cli.md`](07-cli.md) | One CLI grammar as a thin client of `/v1`. |
| 8 | [`08-memory.md`](08-memory.md) | Observations, topics, filing, cost settings, graduation and the KB contract. |
| 9 | [`09-knowledge.md`](09-knowledge.md) | The KB store, curator, search and owner-only management with an audit. |
| 10 | [`10-usage.md`](10-usage.md) | Recording, pricing and filtering spend, with budgets later. |
| 11 | [`11-graph.md`](11-graph.md) | The live pack graph: what is open or touched now. |
| 12 | [`12-activity.md`](12-activity.md) | The history companion to the graph, with no content. |
| 13 | [`13-console.md`](13-console.md) | The console split by system, static hosting, offline and hub-optional. |
| 14 | [`14-plan.md`](14-plan.md) | The build plan, the source for the build. |

`current-api.md` is a snapshot of today's API, for reference.

Each doc is settled and verified. The owner decided the points listed under its "Decisions", and each doc ends with a "Verified against code" section. The docs are frozen as of 2026-12-01: later deviations go to `docs/architecture/decisions/`. The verify reports are under [`verify/`](verify/), one per doc plus `verify/14-plan.md`, the plan review. Build from [`14-plan.md`](14-plan.md).

## The plan

[`14-plan.md`](14-plan.md) is one plan for the full rewrite: 18 features (F1a to F18, with F1 and F9 split into parts) in five phases, plus a table of how today's open features fold in, launch and version numbers, risks and migration, and the answered questions. Each design doc names its features on a "Builds in:" line.

| Phase | Features | Result |
|---|---|---|
| 0. Foundations | F1a to F4 | One contract, SDK, CLI core and the reliability primitives (revision, idempotency, outbox, signed tokens). |
| 1. Hub core and system libraries | F5 to F11 | Pack, workspaces, work, KB, memory, usage, graph and activity on `/v1`. |
| 2. Machines on `/v1` | F12 to F15 | workerd and wolfd on the contract, wolf tools on the SDK, the hub thread relay. |
| 3. Console | F16, F17 | The static, split console on the SDK. |
| 4. Cutover | F18 | Data migration, old routes deleted, one tag set. |

Phases 0 to 3 stay additive. The cutover is 1.0.0. The 7 December launch ships on today's stack.
