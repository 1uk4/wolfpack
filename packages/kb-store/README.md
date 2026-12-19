# @wolfpack/kb-store

The on-disk side of the KB: entries, sections, ledger, history, locks, receipts, sync, plus the shared id/event/mirror helpers and the work store.
Imports only `@wolfpack/kb-core`, external packages and `@wolfpack/{client,protocol,work,engine}`. Subpaths: `.`, `./store`, `./sync`, `./shared`, `./client`.
`@wolfpack/kb` keeps re-exports of the old paths for now.
