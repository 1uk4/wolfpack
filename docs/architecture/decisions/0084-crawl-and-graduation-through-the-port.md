# 0084: the crawl files through `KbPort`; the outbox and the feeder are the only senders

Status: accepted (work-wolfpack-bLmziqx, F9b-5)

## Context

F9b's criterion is "no second direct caller of `/v1/contributions`". Before F9b-5 the crawl client (`packages/memory/src/crawl/hub.ts`) posted each contribution itself when a hub URL was set, read receipts and the hash check with its own fetches, and kept its own dedup. Graduation and promote already filed through `KbPort.submit` (F9b-2, F9b-4).

## Decision

- **The crawl files through the port.** A release calls `KbPort.submit` for each entry; the contribution lands in the wolf's inbox lane and the machine outbox delivers it, in order, once. There is no direct POST. The crawl's own hub posting, its retry bookkeeping and the staged-dedup commit were removed.
- **A refused entry stays visible.** The hub refuses a crawl contribution that may hold a secret. With delivery in the outbox that answer would come back after the release, so `emitCrawl` scans each entry before `submit` with the same function the hub runs (`secretFindings`, moved from hubd into `@wolfpack/kb/shared` (now `@wolfpack/kb-core`); hub behaviour is unchanged). A refused entry is not submitted, is reported in `rejected` and shows as `NOT released` with its entry reference; the others are filed.
- **`KbPort` gains `check`** (additive): `check({wolf, items})` asks which topics the hub already holds with the same hash, in pages of 2000. `unchanged` is undefined when it is unknown. The dry-run preview reads "unchanged" from it and "already curated" from `receipts` (every page, plus the old `curated` list that the first page still carries; `readReceipts` now returns it next to the typed receipts).
- **`SubmitInput` moves onto the protocol `ContributionInput`**: the emit shape plus the typed contribution fields. The contract is one type from the caller to the hub.
- **Memory exports no contribution poster.** `postContribution` and `HubHttpError` moved to `packages/harness/src/wolfd/hub-kb.ts`.
- **The SDK answers `contributions.*`.** `contributions.create` posts the typed body (the answer is the id); `contributions.list` reads the receipts as a page of `{id, workspace}` and filters by `workspace` itself. Neither answers `unavailable` any more.
- **The outbox body is typed** (decision 0081).

## The two senders that remain

Two delivery transports still send to `/v1/contributions`, and neither is a caller in the sense of the criterion:

1. **The machine outbox** (workerd), which delivers the inbox lane's items over the link or HTTP.
2. **`hub-kb.ts`** (wolfd), which feeds the same lane to the hub for a wolf that has no workerd. It keeps its own retry queue.

Nothing that authors a contribution (memory, the crawl, graduation, promote) calls either. Folding `hub-kb.ts` into the machine outbox is deferred to F12 and F15, which own the machine outbox and the VPS wolf. `packages/memory/src/kb-boundary.test.ts` fails when any other non-test source names the exact route (the route table, SDK and hubd are listed as definitions) or when memory imports delivery code from the KB package. Its allow-list holds only the two transports.

## Release is queued, and which path delivers

- **Production delivery is the worker link.** Contributions go over the link (replayed on reconnect, once each, in order; `packages/workerd/src/adapters/link.ts`), or through the wolfd hub-kb feeder. The HTTP outbox flush with `types: ["contribution"]` is **dormant**: no production flusher asks for it. `outbox.e2e.test.ts` still exercises it as a contract check; the link-level test in `contributions.link.test.ts` is the one that proves the delivery path.
- **A release is queued, not sent.** It writes into the inbox lane; the entry is at the hub only once a feeder drains the lane. The feeders are off by default in two cases: link-only workerd needs `WORKERD_FEED=1`, and a wolf with no workerd needs `WOLFPACK_HUB_KB=1`. The release side cannot see either, so it always says so: the result warns `queued ... NOT yet at the hub`, the release record carries `queued: true`, and `via: "hub"` names the route, never a claim of delivery.
- **No lane, no release.** A hub URL without `KB_OPS` has no lane to queue into: preview and release both refuse (`no-target`) before the user confirms.
- **Scan.** The local secret scan also runs on a dry run, so the preview shows the entry as refused. It covers every field the hub scans (everything except `roots`, `update`, `allowedDomains`); a test pins summary, body and source path.

## Graduation

Graduation already filed through the port. The contribution ids it records for `work.graduated` are unchanged. F9b-5 adds no work to the hub's graduate or approve path.

## Open

The helper imports of decision 0080 remain (F9b-6, work-wolfpack-5m3Iw1E), including the secret scan the crawl now uses.

## Amendment: design docs changed

This record amends [08. Memory](../../design/restructure/08-memory.md) section 2: `KbPort` gains `check({wolf, items})`, the hash check (which topics the hub already holds with the same hash). With `receipts` ([0082](0082-receipts-per-contribution-and-a-port-method.md)) the port is `nearest, lint, submit, receipts, check`; the doc lists the first three.
