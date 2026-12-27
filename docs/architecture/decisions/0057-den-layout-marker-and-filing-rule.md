# 0057: the den layout is declared by a marker, and the place of a topic is derived in code

Status: accepted (work-wolfpack-4Yi8V9O, F9c)

## Context

Doc 08 §3 files den topics by the focus of the thread that produced them. Existing dens keep their topics in `<den>/memory/topics`, and nothing may break for a den that has not moved.

## Decision

- A den is in the focus layout only when `<den>/memory/layout.json` says `focus-v1` (`packages/memory/src/den/layout.ts`). A missing or unreadable file, or any other value, reads as legacy.
- Places are `<den>/<workspace>/topics`, `<den>/pack/topics` and `<den>/inbox`. `pack` is the reserved domain name for pack-wide topics; nothing writes it by default. Workspace names may not take a directory name code already keeps at a den root.
- The place is derived in code from the sources the model cites (`packages/memory/src/den/filing.ts`, `placeFor`), never chosen by the model. All-pack sources go to pack; any source without a focus, or a mixed or invalid set, goes to the existing place or the inbox; one valid workspace goes there.
- A topic in a workspace is never moved automatically. Only inbox to workspace is automatic.

## Alternatives rejected

- **Detect the layout by which folders exist.** A half-migrated den would flip layout by accident; one marker, written last, cannot.
- **Let the model name the place.** A wrong or invented name would create a folder; the code check is cheap and testable.
- **Move topics when later sources point elsewhere.** Topics would wander between workspaces with no owner action.

## Consequences

Un-migrated dens behave as before. The inbox here is a den folder; it shares its name with the contribution lane `inbox` in `packages/harness/src/memory/actions.ts` and the two are unrelated. Everything is unused until F18.
