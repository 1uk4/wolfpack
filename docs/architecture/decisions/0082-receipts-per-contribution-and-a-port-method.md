# 0082: Receipts are typed per contribution, and the port gets a `receipts` method

Status: accepted (work-wolfpack-HA48Idv, F9b-4)

## Context

`GET /v1/contributions/receipts` answered `{curated: string[]}`: the den topic ids the curator had handled. It said nothing about what the KB decided, and a topic sent to two workspaces looked like one entry. The curator's receipt files already carried `decision`, `target_id` and `reason` (decision 0012) but not the workspace, and no reader outside memory's den code parsed them. A multi-wolf host answers 400 on `?wolf=`, so the crawl client read the local lane by file name instead.

## Decision

- **One receipt per contribution, typed.** `ContributionReceiptSchema` in `@wolfpack/protocol` (`contribution-receipt.ts`): `id` (`<denTopicId>-<10 hex>`), `denTopicId`, `hashTag`, `workspace`, `decision` (`create`, `merge`, `reject`, `parked`), `targetId`, `targets`, `reason`, `processed`. A contribution is a topic plus a content hash. A topic sent to two workspaces is two contributions, so two receipts, each naming its own workspace. The curator now writes a `workspace:` line (the domain the entry went to; the contribution's domain hint when nothing was placed).
- **The route is additive and paged.** The answer is `{curated, receipts, next?}`. `curated` stays for readers that predate this; `receipts` is one page in receipt-id order. Query `limit` (1 to 500, default 200) and `cursor` page it. The page lists directory names and reads only that page's files, so a request costs `limit` reads however many receipts exist. `POST /v1/contributions/check` keeps its 2000-item body limit; the constant is exported (`CONTRIBUTION_CHECK_MAX_ITEMS`) and a longer list is sent in pages by the client.
- **Old receipts read.** A file with only `outcome` maps to the decision; the target comes from the routing JSON or the detail line; the workspace comes from the handled contribution's `domain_hint` when that file is still there, and is left out otherwise. An `unclassified` receipt reads as `parked`, with its pending domain as the workspace.
- **A fifth `KbPort` method: `receipts`.** `nearest`, `lint` and `submit` cover what memory sends and asks. Reading what the KB decided is a fourth thing memory needs (the promote pass, the crawl client's "already curated" check), and the file format and the hub route are KB knowledge that memory must not parse. The method returns one page, from the hub when a hub is the target and from the local lane otherwise, and `null` when a hub is the target but did not answer: unknown, never "none". An older hub that answers only `curated` gives an empty page plus the old list. The reader (`readReceiptPage` in `@wolfpack/kb-store/shared`) is shared by the hub route and the local lane. The crawl client moves onto the method in F9b-5.

## Consequences

The pinned hub test that compared the whole receipts answer to `{curated: []}` now expects the added `receipts: []` (test-change). No synchronous work is added to hubd's graduate or approve paths: the route reads asynchronously and only the page asked for.

## Notes added in review

- **One topic and body, one workspace.** A receipt and a contribution file are named `<denTopicId>-<10 hex of the content hash>`. No memory, crawl or graduation path can send the same topic with the same body to two workspaces: the wolf's dedup (`emitted.json`) keys on the topic id and skips an unchanged body whatever its `domainHint` (pinned in `emitDelta.test.ts`). Two workspaces for one topic therefore always carry different bodies, so different hashes and different receipt names. The workspace is not added to the id.
- **Paging is by id, not by time.** A cursor is the last receipt id, so a reader that polls with a saved cursor can miss a receipt whose id sorts before it. Use it to read everything, not to follow new arrivals. The old `curated` list now rides the first page only, so a later page does not rescan the handled directory.
- **`readReceipts` answers `null` for any non-2xx**, a 403 included: "unknown", never "none".
- **An unclassifiable receipt shows as `parked`** with the reason `unreadable receipt: ...`, so it is neither dropped nor read as a decision that retires a topic.

## Amendment: design docs changed

This record amends [08. Memory](../../design/restructure/08-memory.md) section 2, which defines `KbPort { nearest, lint, submit }`. As built, `KbPort` has a fourth method, `receipts` (typed receipts, one page; `null` when a hub target did not answer). The receipts route answer also grew from `{curated}` to `{curated, receipts, next?}`. A fifth method, `check`, was added by [0084](0084-crawl-and-graduation-through-the-port.md).
