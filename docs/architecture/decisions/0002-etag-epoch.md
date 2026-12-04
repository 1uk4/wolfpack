# 0002. The item ETag is `<epoch>.<revision>`

Status: accepted (owner decision, work-wolfpack-4RWnLKp, feature F4). Amends F1c (`work-wolfpack-23D3NgE`).

## Context

F1c fixed the item ETag as `"<revision>"` that "derives from nothing else" (`packages/protocol/src/v1/revision.ts`,
[reliability.md](../reliability.md) Wire shapes). F4 built `<epoch>.<revision>` in hubd: the epoch is 8 hex chars in
`<dataDir>/work-epoch`, outside the exported KB, regenerated on import. A restored export restarts revisions at old
values, so a bare revision would let a pre-restore `If-Match` match a different item state.

## Decision

1. The ETag is `<epoch>.<revision>` (for example `3fa9c01b.7`). `formatEtag(epoch, revision)`, `parseEtag`, `parseIfMatch`
   and `ifMatchHolds` in `@wolfpack/protocol` implement the one grammar; hubd, the batch `if_match` and the outbox `ifMatch`
   share it. A header may wrap the value in double quotes; `*` still matches any existing item.
2. Clients treat the ETag as opaque and only echo it. `revision` stays a plain integer field in reads.
3. A stale `If-Match` stays 409 `conflict` (with `details.etag`) until the F18 cutover, because the memory package's Record
   compaction retries on 409. At F18 it becomes 412 `precondition_failed` per 06-contract.md.

## Consequences

- A restored export never matches a pre-restore `If-Match`: the import starts a new epoch.
- `PreconditionFailedDetails` carries `expected`, `current` and `etag` as ETag strings.
- The legacy 16-hex body-hash `If-Match` fallback in hubd is removed at F18.

## Amendment: design docs changed

This record also amends [06. Contract](../../design/restructure/06-contract.md), ETag section, which says the ETag is the revision and that the per-item `revision` is the `If-Match` value. As built, the ETag is `<epoch>.<revision>`; `revision` stays a plain integer in reads and is not the `If-Match` value itself. The 412 at cutover is unchanged. `reliability.md` was updated to match.
