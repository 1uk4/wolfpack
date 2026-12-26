# 0059: den migration is a memory-package function and a CLI command


Now: the command is deleted (the den layout is migrated everywhere); `planMigration` and `migrate.ts` no longer exist.
Status: removed (the command and migrate.ts are deleted; the den layout is migrated everywhere). Was: accepted (work-wolfpack-4Yi8V9O, F9c)

## Context

An existing den has its topics in `<den>/memory/topics` and an unstamped pool. Moving it to the focus layout must be opt-in and safe to repeat.

## Decision

- The move is `planMigration` and `applyMigration` in `packages/memory/src/migrate.ts` (since removed), public from the memory package, and a CLI command called it. That command was removed once every machine was migrated.
- It refuses a live wolf: it asks the wolfd socket and stops with `WolfLiveError` when the wolf answers.
- Order: backup to `<den>/.memory/backup/migrate-<time>`, copy topics to their places, rewrite the pool, write the layout marker last, remove the old files. A crash before the marker leaves a legacy den; a rerun gives the same result.
- A topic with a work item files under that item's workspace, which is the domain read from the id `work-<domain>-<id>`, the same as a thread focus (`packages/harness/src/wolfd/focus/focus.ts`). An id that does not resolve, or gives an invalid name, files to the inbox.

## Alternatives rejected

- **Migrate on first start.** A live wolf could write while files move.
- **A script outside the package.** It could drift from the layout code the readers use.

## Consequences

Nothing migrates by itself. Until F18 uses the layout, a migrated den reads the same through `readDenTopics`.
