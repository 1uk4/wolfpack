# Cutover (F18)

Status: Stub. Filled in as built by F18-13.

F18 is the cutover release: one release makes `/v1` the only contract, at 1.0.0. It ships in two parts. Part 1 completes the new hub, adds the migration tooling and the release plumbing, and leaves the legacy routes answering on switch day. Part 2 deletes the legacy routes and tags 1.0.0. Rollback is the previous tag set plus the pre-migration snapshot. After cutover, writes to the old data are export-only.

Design references (frozen):

- [01. Workspace](../design/restructure/01-workspace.md)
- [06. Contract](../design/restructure/06-contract.md)
- [14. Build plan](../design/restructure/14-plan.md): [section 1, Phase 4: Cutover](../design/restructure/14-plan.md#phase-4-cutover) and [section 4, Risks and migration](../design/restructure/14-plan.md#4-risks-and-migration)

Decision records reserved for F18: 0075, 0076, 0077, 0078, 0079. They do not exist yet.

## Steps

TODO: filled in as built by F18-13.

## Migrations

TODO: filled in as built by F18-13.

## Rollback

TODO: filled in as built by F18-13.

## Release notes

TODO: filled in as built by F18-13.
