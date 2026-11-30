# Step 10: Usage

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`
**Builds in:** F10 (groundwork). The full feature comes later. See [14-plan.md](14-plan.md).

Usage is what the pack spends: tokens and cost per model call. This step fixes what is recorded, how it is priced and filtered, what is built now and what comes later.

## 1. Today

**The event.** One `UsageEvent` per model call: id, time, wolf, source, session, use (main, subagent or step), provider, billing, model, tokens, cost and cost source. It is written to a monthly file in the wolf's den (`usage/YYYY-MM.jsonl`). It has no machine, workspace, item or thread.

**Three ingest paths** feed the ledger in the local data folder:
- wolfd, after each turn, with a 5 second debounce;
- an hourly job (macOS only);
- the manual `usage ingest` command.

**Two price paths:**
- The engine prices events at ingest from the model catalog. A reported cost wins. Subscription calls are notional. Models not in the catalog are marked unknown. There is no override.
- The console has a second, generated price table (about 1700 lines, from OpenRouter). It prices console chat turns at read time, from a different source and a different record type. The two can disagree.

**Aggregation** is already pure. It groups by wolf, model, billing, source, use and day. Each row splits API, notional and other cost, and counts unpriced calls.

**Built today:**
- `wolfpack usage`: calls, tokens, API, notional and other dollars, and an unpriced count. Flags: `--since`, `--by wolf|model|billing|source|use|day`, `--json`, `--no-ingest`.
- `usage context`.
- The post-turn ingest and the hourly job.
- The console's per-turn, per-session and per-job cost, in its own store.
- A filter object with `since` and `wolf` only.

**Not built:**
- Hub: no usage route, and nothing syncs.
- **No usage dashboard in the repo.** The one the owner uses lives outside it (`frames/usage-dashboard`: a Python refresh script and an HTML template).
  - Controls: tabs, a multi-select wolf picker and a range picker.
  - Cards: per-day tokens and cost, by wolf (ignores the filter), model mix, by model, by group, 5-hour windows, weekly mix, plan-limit probe, heatmaps, active hours, and GitHub dollars per commit.
  - It has no workspace, feature, item, step, thread or machine view.
  - The console version replaces it later (section 5).

**Size:** the November ledger is about 105k rows.

**Why it matters (report for 23 to 29 November, $953 notional):** 200k-context threads plus one expensive model came to about $700, since fixed. Spend runs at $26 to $71 a day. Memory came to $24.5 a week. Conclusion: do not build a 1-hour cache.

## 2. What the record gains

Old rows stay valid. New fields:
- machine, thread, workspace, item (optional);
- step: chat, subagent, observe, consolidate, distill, curate, graduation, tidy or other;
- a price table version.

Subagent calls inherit the parent's item.

**Price table as data.** A shipped default plus an owner override, in front of the model catalog. It lives in pack-level settings, not workspace settings, because prices are per model and models are pack-wide. Unpriced calls show a visible count and are never silently zero.

## 3. Filters

| Filter | State today | Plan |
|---|---|---|
| wolf, model, since | work today | keep |
| until | easy | add |
| step | partial, via `use` | new field |
| thread | not answerable: ledger rows carry no `session` (the durable reader knows the conversation id but does not store it) | new `thread` field, filled at ingest |
| machine, workspace, item | missing | new fields, stamped at call time |
| feature | not stored | resolved at read time (section 4) |

CLI: `wolfpack usage --by step|workspace|item|feature|model|wolf`.

## 4. Feature roll-up

- The item is recorded at call time. The binding is ephemeral, so it cannot be backfilled later.
- The feature is not stored. It is resolved at read time, through the work parent chain: a hub query, `GET /v1/usage?by=feature`.
- Subagent calls count under the parent's item.

## 5. Groundwork now and the full feature later

**Groundwork now, inside the restructure (about 6 tasks):**
1. Event fields (section 2).
2. Step tagging, and call-time stamping of machine, workspace, item and thread.
3. One price source, with a pack-level override and a table version.
4. One ingest path: wolfd after each turn. The hourly job and `usage ingest` are removed.
5. The `@wolfpack/usage` library: schema, prices, ledger, aggregate, budget.
6. The `GET /v1/usage` shape on the local ledger.

**Full feature later, as its own feature (about 12 to 14 tasks):**
- the console dashboard, replacing the one outside the repo (about 4 with the removal below);
- removing the console's own price table (1 to 2);
- feature roll-up (2);
- CLI flags (1);
- budgets (3);
- hub totals (2);
- estimates (2).

**If the groundwork is skipped:** history is permanently unattributable, Memory and KB steps go untagged, the two price paths keep disagreeing, Linux stays blind, and budgets would need a later migration.

## 6. Budgets

Budgets belong to the later feature, but the groundwork keeps room for them.
- **Hard:** refuses new calls, lets the running turn finish, and shows a banner. Background steps check before they start.
- **Soft:** a `usage.budget-warning` event at 80% and 100%.
- **Counted cost:** notional subscription cost, labelled as such, with an "API-billed only" toggle.
- The hub holds the budget against the sum of a wolf's machines.
- Per wolf, the budget is `{mode: none|soft|hard, perDay}` (step 3). The default is `none`.
- **Estimates:** one `estimate()` is shared by the Memory and Knowledge plan routes. It gives a range.

## 7. Sync

- Rows stay local, on the machine.
- A daily summary per wolf, machine, workspace and step goes to the hub with `POST /v1/usage`. It is on by default, and can be switched off per machine. (`/v1/activity` stays the content-free live pack-map channel and carries no usage.)
- `GET /v1/usage` reads it.

## 8. All-local

The same routes run. The local hub reads the local ledger.

## 9. Core and optional parts

Recording is core: the library, the ledger and prices. Budgets, warnings and hub summaries are optional and plugin-shaped, so they can be turned off.

## 10. Decisions

Settled by the owner on 2026-11-30:
1. Groundwork now, the full feature later (sections 5 and 6).
2. The item is recorded at call time. The feature is resolved at read time.
3. A hard budget refuses new calls and lets the turn finish.
4. Budgets count notional cost, with an API-billed-only toggle.
5. Hub totals are on, and can be switched off per machine.
6. The price override is pack-level.

## 11. Unread

Check these at build time:
- how the stored conversation id becomes the new `thread` field at ingest (`session` is not stored today);
- `ingest.ts`;
- the pi-ai catalog numbers and the console price table in detail;
- the dashboard's refresh script and template in detail.
