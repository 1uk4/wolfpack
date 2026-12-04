# 0015. Pack ETag, required If-Match, the cwd sidecar and the reserved `owner`

Status: accepted (work-wolfpack-x05JWsM, feature F5). Amends [0002](0002-etag-epoch.md) and [0014](0014-generated-domains-yaml.md).

## Context

F5-4 makes `/v1/pack`, `/v1/machines` and `/v1/wolves` the only hub writers of the pack. Every one of those writes must be one revision, and a stale editor must not overwrite a newer pack.

## Decision

1. The pack ETag is `"<epoch>.<revision>"` (0002). The epoch is 8 hex chars in `<dataDir>/pack/epoch`, created on the first read. It is not exported, and `importHub` forgets the cached epoch, so an ETag from before an import never matches the imported pack.
2. `If-Match` is required on `PUT`/`PATCH /v1/pack`, `PATCH /v1/machines/:id`, `POST /v1/wolves`, `PATCH`/`DELETE /v1/wolves/:name` and `POST /v1/wolves/:name/retire`. Missing: 428 `precondition_required`. Stale: 409 `conflict` with `details.etag` (the hub keeps 409 until F18; the client maps a 409 carrying an etag to `precondition_failed`). `GET` honours `If-None-Match` (304).
3. One write path: `registry.mutatePack` (one queue: read, precondition, change, `writePack(expectRevision)`, regenerate `domains.yaml`). The registry routes use the same queue, so one revision sequence exists. `PATCH` is an RFC 7396 merge patch followed by strict `parsePack`; `revision` is not patchable.
4. A wolf's `cwd`/`workspace` stays out of the new routes (400, pointing at the machine's `local.yaml`). The hub keeps them in `pack/wolf-cwd.json` until F12 gives `local.yaml` a reader (amends 0014 point 5).
5. `owner` is the reserved assignee and cannot be a wolf name. Retire hands the wolf's open items to `owner` (or `reassignTo`) and then sets `retired` in one pack write. A failure midway leaves the wolf active; retrying is safe. Retiring a retired wolf changes nothing.
6. The hub's in-memory registry (wolves, hosts, domains) is a CACHE of `pack.yaml`. Its own write path (`mutate`, `mutatePack`) replaces it from the file it just wrote, and reads never poll the disk. Any other writer of `pack.yaml` is outside the contract: restart hubd after a hand edit. One function, `registry.wolvesView()`, is the wolf list behind `GET /v1/wolves` and `GET /v1/registry/wolves`.
7. Retire takes the pack queue first and the work-writer queue second (the hand-over runs inside it); nothing takes them in the other order. The hand-over releases every claim the wolf holds, finished items included, and reassigns only its open items; claims and reassignments use the calling operator as actor. `__proto__`, `constructor` and `prototype` are refused as patch keys and wolf names, and every lookup uses own properties.
8. `importHub` forgets the pack epoch before it swaps the imported tree in, so a failure leaves the target untouched. It is the only restore path that writes `pack/`.
9. Machine and wolf live state comes only from `live-state.ts` (`machineLink`, `wolfState`), so F5-5 presence replaces one module.

## Amendment: design docs changed

Point 2 adds a status the error table in [06. Contract](../../design/restructure/06-contract.md) does not list: 428 `precondition_required` for a pack or wolf write sent without `If-Match`. The doc says only that writes need `If-Match` and that a mismatch is 412 at cutover (409 `conflict` today). Until doc 06 gains 428, this record is the source.
